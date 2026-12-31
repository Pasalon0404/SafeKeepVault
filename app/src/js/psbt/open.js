// ---- INGEST COMPLETE → REVIEW ----

/**
 * Sniff-and-normalize PSBT ingest bytes.
 *
 * The Courier tool saves PSBTs to the Transfer Drive as either
 * Base64 or Hex text (for QR-transport compatibility). When the
 * user later re-loads one of those files into the PSBT Signer,
 * the raw bytes handed back by the FileReader are the ASCII
 * encoding of the PSBT — not the binary payload the parser
 * expects — and the parser crashes with:
 *   "Reader(magic):bytes: cannot find terminator."
 *
 * This helper is a defensive parsing layer for the Signer only.
 * It sniffs the ingest bytes and normalizes them into a raw
 * binary Uint8Array before the parser ever sees them:
 *
 *   1. If the buffer already starts with the PSBT magic
 *      (70 73 62 74 ff) → already binary, return as-is.
 *   2. If it decodes as text and starts with "cHNid" (Base64
 *      of the magic) → Base64-decode.
 *   3. If it decodes as text and starts with "70736274ff"
 *      (hex of the magic, case-insensitive) → hex-decode.
 *   4. Otherwise return the input untouched so the parser can
 *      surface its original error on a genuinely malformed file.
 *
 * No crypto / signing logic is touched — this is strictly
 * format-normalization on the ingest boundary.
 */
function _psbtNormalizeIngestBytes(bytes) {
    if (!bytes || !bytes.length) return bytes;

    // Case 1: raw binary PSBT — magic bytes at offset 0
    if (bytes.length >= 5 &&
        bytes[0] === 0x70 && bytes[1] === 0x73 &&
        bytes[2] === 0x62 && bytes[3] === 0x74 &&
        bytes[4] === 0xff) {
        return bytes;
    }

    // Try ASCII / UTF-8 interpretation for cases 2 & 3
    let text = '';
    try {
        text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch (_) {
        return bytes;
    }
    if (!text) return bytes;

    // Strip a UTF-8 BOM, then trim surrounding whitespace
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    text = text.trim();
    if (!text) return bytes;

    // Case 2: Base64 — PSBT magic encodes to "cHNid..."
    // Accept both standard and URL-safe alphabets, and ANY internal
    // whitespace (wrapped exports may break the magic prefix across
    // a line boundary, so we strip whitespace BEFORE pattern-matching
    // rather than allowing \s inside the regex).
    const b64Cleaned = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    if (/^cHNid[A-Za-z0-9+/=]+$/.test(b64Cleaned)) {
        try {
            const binStr = atob(b64Cleaned);
            const out = new Uint8Array(binStr.length);
            for (let i = 0; i < binStr.length; i++) out[i] = binStr.charCodeAt(i);
            if (out.length >= 5 &&
                out[0] === 0x70 && out[1] === 0x73 &&
                out[2] === 0x62 && out[3] === 0x74 &&
                out[4] === 0xff) {
                console.log('[PSBT-INGEST] Base64 payload detected (' + b64Cleaned.length + ' chars) → decoded to ' + out.length + ' binary bytes.');
                return out;
            }
        } catch (e) {
            console.warn('[PSBT-INGEST] Base64 decode failed:', e.message);
        }
    }

    // Case 3: Hex — PSBT magic encodes to "70736274ff..." (case-insensitive)
    // Tolerate an optional 0x prefix and internal whitespace.
    const hexCleaned = text.replace(/\s+/g, '').replace(/^0x/i, '');
    if (/^70736274ff[0-9a-fA-F]+$/i.test(hexCleaned) && hexCleaned.length % 2 === 0) {
        try {
            const out = new Uint8Array(hexCleaned.length / 2);
            for (let i = 0; i < out.length; i++) {
                out[i] = parseInt(hexCleaned.substr(i * 2, 2), 16);
            }
            console.log('[PSBT-INGEST] Hex payload detected (' + hexCleaned.length + ' chars) → decoded to ' + out.length + ' binary bytes.');
            return out;
        } catch (e) {
            console.warn('[PSBT-INGEST] Hex decode failed:', e.message);
        }
    }

    // Case 4: unrecognizable — hand through as-is.
    return bytes;
}

// Cached audit result — used by passphrase change handler to re-audit
let _psbtLastAuditResult = null;
let _psbtLastTx = null;
// Diet-PSBT acknowledgment flag: when an unverified change output is
// detected (BlueWallet BBQR multisig export, etc.), the user must click
// "Acknowledge & Proceed" to confirm they have manually verified the
// change address on their coordinator. Reset on every new ingest and
// on every passphrase change (which re-runs the audit).
let _psbtDietAcknowledged = false;

/** Is the change unverified because no seed is loaded, not because the PSBT leaves something out? */
function _psbtNoSeedChange(audit) {
    return !!audit && audit.outputs.some(o => o.category === 'unverified-change' && o.noSeed);
}

/** Does any change go to our own key at a path wallet apps don't look at? */
function _psbtUnusualChange(audit) {
    return !!audit && audit.outputs.some(o => o.category === 'unverified-change' && o.unusualPath);
}

// Monotonic ingest generation counter. Incremented at the TOP of every
// _psbtIngestComplete call. Any async work spawned by an ingest captures
// its generation in a local and aborts at the await boundary if a newer
// ingest has started — guarantees that a stale audit result from a
// prior-interrupted ingest can never leak into the current PSBT's UI
// state (which was the suspected source of the intermittent
// "hijack detected" false positive across rapid sequential tests).
let _psbtIngestGeneration = 0;

let _psbtIngestVia = '';   // how the unsigned PSBT arrived: 'ur', 'bbqr', 'qr' (one static QR), 'courier', 'file', 'flash' or ''

async function _psbtIngestComplete(psbtBytes, filename, via) {
    // Signatures coming back for the transaction being co-signed are added to
    // it; everything else is loaded as a transaction to review.
    if (_psbtTakeReply(psbtBytes)) return;
    _psbtIngestVia = via || '';
    _psbtNonceShowAnyway = false;
    // A new transaction starts with the Signing Key card folded (it opens by
    // itself if the seed doesn't match), unless another seed or a passphrase
    // is already in use.
    try {
        const _pp = document.getElementById('psbt-passphrase');
        const _keep = _psbtKeySource !== 'vault' || (_pp && _pp.value);
        const _more = document.getElementById('psbt-key-more'), _adv = document.getElementById('psbt-advanced');
        if (_more) _more.open = !!_keep;
        if (_adv) _adv.open = false;
    } catch (_) {}
    if (via !== 'flash') { try { _psbtFlashSaved = null; _psbtFlashOutStatus('', ''); } catch (_) {} }
    // ------------------------------------------------------------------
    // HARD STATE RESET — first line of the function.
    // ------------------------------------------------------------------
    // Zero EVERY module-scope cache that feeds the audit or gate before
    // we do any parse work. Without this, a partially-completed prior
    // ingest (or a re-ingest triggered without going back to the
    // dashboard) could leave `_psbtLastAuditResult.hijackDetected = true`
    // sitting in memory, and that stale flag would render a hijack
    // banner for the new PSBT until the new audit finishes overwriting
    // it — producing an intermittent false positive.
    const myGeneration = ++_psbtIngestGeneration;
    _psbtLastAuditResult = null;
    _psbtLastTx = null;
    _psbtOriginalV2Bytes = null; // cleared every ingest; set only for v2 PSBTs
    _psbtSpInputProofs = null;   // cleared every ingest; set by downgrade for SP v2
    _psbtSpGlobalProofs = null;  // cleared every ingest; set by downgrade for SP v2
    _psbtDietAcknowledged = false;
    if (_psbtCachedPsbtFps && typeof _psbtCachedPsbtFps.clear === 'function') {
        _psbtCachedPsbtFps.clear();
    } else {
        _psbtCachedPsbtFps = new Set();
    }
    _psbtFpMatchState = { computed: false, noFpData: false, hasWildcard: false, matches: false };
    if (typeof _psbtVerifyReset === 'function') {
        try { _psbtVerifyReset(); } catch (_) {}
    }
    // Clear any lingering sign-lock banner from a prior PSBT so the
    // new ingest starts with a clean visual state (the gate will
    // re-inject it if needed based on the fresh audit result).
    var _priorLockBanner = document.getElementById('psbt-sign-lock-banner');
    if (_priorLockBanner && _priorLockBanner.parentNode) {
        _priorLockBanner.parentNode.removeChild(_priorLockBanner);
    }

    _psbtLoadedBytes = psbtBytes;
    _psbtLoadedFilename = filename;

    try {
        const btcLib = window.BtcMath?.btcSigner;
        const bip39Lib = window.BtcMath?.bip39;
        const HDKeyLib = window.BtcMath?.HDKey;
        if (!btcLib) throw new Error('btc-signer not loaded. Rebuild with Vite.');

        // ---- Compute masterKey (needed for SP derive-and-fill + audit) ----
        // Derived BEFORE the v2 downgrade: a BIP-375 Silent Payment PSBT arrives
        // with an UNRESOLVED output (PSBT_OUT_SP_V0_INFO but no scriptPubKey), and
        // the downgrade shim must derive that output's Taproot script from this
        // seed's input keys and compile it into the unsigned tx.
        let masterKey = null;
        let myFingerprint = '';
        if (bip39Lib && HDKeyLib) {
            try {
                let mnemonic = null;
                if (_psbtKeySource === 'vault') {
                    const session = window.SeedSession?.get();
                    if (session?.mnemonic) mnemonic = session.mnemonic;
                } else {
                    const tmp = document.getElementById('psbt-temp-seed-input')?.value?.trim();
                    if (tmp && tmp.split(/\s+/).length >= 12) mnemonic = tmp;
                }
                if (mnemonic) {
                    const passphrase = document.getElementById('psbt-passphrase')?.value || '';
                    const seed = await bip39Lib.mnemonicToSeed(mnemonic, passphrase);
                    // Post-await generation check: if another ingest started while
                    // we were awaiting the seed derivation, abort this one so its
                    // stale masterKey / audit can't clobber the newer ingest.
                    if (myGeneration !== _psbtIngestGeneration) {
                        if (seed instanceof Uint8Array) seed.fill(0);
                        console.log('[PSBT-AUDIT] Aborting stale ingest generation', myGeneration, '— superseded by', _psbtIngestGeneration);
                        return;
                    }
                    masterKey = HDKeyLib.fromMasterSeed(seed);
                    myFingerprint = (masterKey.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0');
                    // Zero the seed buffer (masterKey retains its own copy)
                    if (seed instanceof Uint8Array) seed.fill(0);
                }
            } catch (e) {
                console.log('[PSBT-AUDIT] Could not derive masterKey for audit:', e.message);
            }
        }

        // ---- PSBT v2 (BIP-370) → v0 downgrade (with SP derive-and-fill) ----
        // BIP-375 Silent Payment PSBTs are exported as v2 with an unresolved SP
        // output. The shim rebuilds a v0 PSBT AND, when an output has
        // PSBT_OUT_SP_V0_INFO (0x09) but no script (0x04), derives the Taproot
        // script from our input keys and compiles it into the unsigned tx — the
        // derivation IS the security gate (it throws on missing/foreign keys).
        // The SP byte-walker reads _psbtLoadedBytes, so we reassign it.
        if (_psbtDetectV2(psbtBytes)) {
            // Preserve the original v2 envelope so signatures can be merged back
            // into it for export (BIP-375 mandates v2 for SP; Sparrow rejects v0).
            _psbtOriginalV2Bytes = psbtBytes.slice();
            let _v0 = null;
            try {
                _v0 = downgradePSBTv2(psbtBytes, { masterKey, myFingerprint, btcLib });
            } catch (e) {
                const _why = (e && e.message) ? e.message : String(e);
                console.error('[PSBT] v2→v0 downgrade failed:', _why);
                psbtShowStatus(
                    '<strong>SIGNING BLOCKED:</strong> this PSBT v2 (BIP-370) could not be ' +
                    'prepared for signing. For a Silent Payment this usually means the output ' +
                    'could not be cryptographically derived from your seed (for example an input ' +
                    'that is not yours). Details: ' + _why,
                    'error'
                );
                return;
            }
            console.log('[PSBT] Downgraded PSBT v2 → v0 (' + psbtBytes.length + ' → ' + _v0.length + ' bytes)');
            psbtBytes = _v0;
            _psbtLoadedBytes = _v0; // SP byte-walker + snapshots read this
        }

        const tx = btcLib.Transaction.fromPSBT(psbtBytes, { network: PSBT_NETWORK });
        _psbtLastTx = tx;

        // The saved wallets are read when the signer opens; a PSBT loaded
        // straight away must still be checked against them.
        if (_savedWalletsLoading) {
            try { await _savedWalletsLoading; } catch (_) {}
        }

        // Final generation check before the synchronous audit. Any
        // ingest that started while we were deriving above has already
        // reset the module state — refuse to write this one's results
        // on top of it.
        if (myGeneration !== _psbtIngestGeneration) {
            console.log('[PSBT-AUDIT] Aborting stale ingest generation', myGeneration, 'at audit gate');
            return;
        }

        // ---- Run the audit engine ----
        const auditResult = _psbtAuditWithSavedWallets(tx, masterKey, myFingerprint);
        // One more generation check — the synchronous audit can take
        // milliseconds on large PSBTs and a user click could have fired
        // a new ingest in that window.
        if (myGeneration !== _psbtIngestGeneration) {
            console.log('[PSBT-AUDIT] Discarding audit result from stale generation', myGeneration);
            return;
        }
        // Inputs requesting a sighash other than DEFAULT/ALL (read by the sign gate).
        auditResult.unsafeSighashInputs = _psbtUnsafeSighashInputs(tx);
        _psbtLastAuditResult = auditResult;

        // Build review HTML from audit results
        const reviewHtml = _psbtBuildReviewHtml(tx, auditResult);
        document.getElementById('psbt-review-outputs').innerHTML = reviewHtml.outputsHtml;
        document.getElementById('psbt-review-fee').innerHTML = reviewHtml.feeHtml;
        // Every signature already in it, and its nonce (NONCE_CHECK_DESIGN.md).
        _psbtShowSigCheck('review', psbtBytes).catch(() => {});

        // Fingerprint matching (existing feature)
        _psbtCheckFingerprints(tx);

        // ---- VERIFICATION GATE ----
        // Initialize per-destination verification state, render QR codes
        // into the newly-injected verification cards, and evaluate the
        // sign button lock. The gate function handles hijack state,
        // unverified state, and fully-verified state in one place.
        _psbtVerifyInit(reviewHtml.destinations || []);
        _psbtRenderVerifyQRs();
        _psbtUpdateSignGate();

        // Surface hijack banner in the status line (gate handles the button).
        const unsafeSighash = auditResult.unsafeSighashInputs;
        if (unsafeSighash.length) {
            psbtShowStatus(
                '<strong>SIGNING BLOCKED:</strong> This PSBT asks for a signature that would not cover the whole transaction (' +
                unsafeSighash.map(u => 'input ' + u.index + ': ' + _psbtSighashName(u.sighash)).join(', ') + '). ' +
                'Whoever holds such a signature could change where the funds go. SafeKeep only signs with SIGHASH_ALL. ' +
                'Create the transaction again in your wallet with the default signature type.',
                'error'
            );
        } else if (auditResult.hijackDetected) {
            psbtShowStatus(
                '<strong>SIGNING BLOCKED:</strong> One or more change outputs failed the derivation proof. ' +
                'The output script does not match the pubkey derived from your seed at the claimed path. ' +
                'This PSBT may be malicious. Do NOT sign it unless you understand exactly why the scripts differ.',
                'error'
            );
        } else if (auditResult.unverifiedChangeDetected) {
            // Soft warning. Signing is NOT blocked outright —
            // the user must verify the change address on their coordinator
            // and click Acknowledge & Proceed to clear the gate.
            psbtShowStatus(_psbtUnusualChange(auditResult)
                ? '<strong>&#9888; UNUSUAL CHANGE ADDRESS:</strong> Change goes to your own key, but at an address your wallet app may never find. ' +
                  'Unless you set this up yourself, don&rsquo;t sign. The reason is with the change output below.'
                : '<strong>&#9888; UNVERIFIED CHANGE:</strong> ' + (_psbtNoSeedChange(auditResult)
                    ? 'No seed is loaded, so SafeKeep cannot verify the change address itself. '
                    : 'This PSBT lacks the metadata needed to auto-verify the change address ' +
                      '(e.g. a BlueWallet BBQR "diet" export without cosigner pubkeys or witnessScript). ') +
                'You <strong>MUST</strong> manually verify the change address on your coordinator before signing. ' +
                'Review the outputs below, then click <em>Acknowledge &amp; Proceed</em> on the highlighted card to unlock signing.',
                'warning'
            );
        }

        // Show review phase
        document.getElementById('psbt-phase-ingest').style.display = 'none';
        document.getElementById('psbt-phase-review').style.display = 'block';
        psbtSetStep(2);
        if (!unsafeSighash.length && !auditResult.hijackDetected && !auditResult.unverifiedChangeDetected) {
            psbtShowStatus('', '');
        }

    } catch (err) {
        psbtShowStatus(`Failed to parse PSBT: ${err.message}`, 'error');
    }
}

