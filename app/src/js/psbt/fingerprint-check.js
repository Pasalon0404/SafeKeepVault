// Extract all unique fingerprints from the PSBT
function _psbtExtractPsbtFingerprints(tx) {
    const fps = new Set();
    tx.inputs.forEach(inp => {
        const entries = _psbtGetDerivEntries(inp.bip32Derivation)
            .concat(_psbtGetDerivEntries(inp.tapBip32Derivation));
        entries.forEach(d => {
            const fp = _psbtNormalizeFp(d.fingerprint);
            if (fp) fps.add(fp);
        });
    });
    return fps;
}

// Cached PSBT fingerprints (set during ingest, used by passphrase recheck)
let _psbtCachedPsbtFps = new Set();

// Cached fingerprint-match state. Read by _psbtUpdateAuditGate() so the
// gate can react to the force-sign checkbox without re-deriving the key.
// Keys:
//   computed     — true once _psbtRenderFingerprintMatch has run at least once
//   noFpData     — PSBT carried zero fingerprint entries (signer will try all paths)
//   hasWildcard  — PSBT contains the 00000000 wildcard fp
//   matches      — active fp was found in the PSBT's declared signer set
let _psbtFpMatchState = { computed: false, noFpData: false, hasWildcard: false, matches: false };

function _psbtCheckFingerprints(tx) {
    _psbtCachedPsbtFps = _psbtExtractPsbtFingerprints(tx);
    _psbtRenderFingerprintMatch();
}

// ------------------------------------------------------------------
// Audit Gate
// ------------------------------------------------------------------
// Two-step conditional render: hide the entire Transaction Audit card
// (and its destination-verification checklist) unless EITHER
//   * the active fingerprint matches a declared signer, OR
//   * the PSBT contains a wildcard fingerprint (00000000), OR
//   * the PSBT declares no fingerprints at all (nothing to match against), OR
//   * the user has explicitly ticked "Force Sign by Pubkey Match".
//
// In every other case we show a small mismatch notice in place of the
// audit and disable the Sign button. This keeps the user from being
// asked to tick destination checkboxes for a transaction they can't
// actually sign yet — which was the root of the UX confusion that
// showed up after the Diet PSBT / BlueWallet changes landed.
function _psbtUpdateAuditGate() {
    var auditCard = document.getElementById('psbt-audit-card');
    var gatedNotice = document.getElementById('psbt-audit-gated-notice');
    var signBtn = document.getElementById('psbt-sign-btn');
    if (!auditCard || !gatedNotice) return;

    // If the FP state hasn't been computed yet (review phase just
    // entered, fp derivation still in flight), default to showing the
    // audit. _psbtRenderFingerprintMatch() will call us again with
    // authoritative state once it finishes the async key derivation.
    if (!_psbtFpMatchState.computed) {
        auditCard.style.display = '';
        gatedNotice.style.display = 'none';
        if (signBtn) signBtn.disabled = false;
        return;
    }

    var forceSign = document.getElementById('psbt-force-sign')?.checked || false;
    var unlocked = _psbtFpMatchState.matches
                || _psbtFpMatchState.hasWildcard
                || _psbtFpMatchState.noFpData
                || forceSign;

    if (unlocked) {
        auditCard.style.display = '';
        gatedNotice.style.display = 'none';
        // Don't force-enable the sign button here — other gates
        // (hijack, diet-PSBT acknowledgment) may still legitimately
        // disable it. Just clear OUR gate by letting _psbtUpdateSignGate
        // take over.
        if (typeof _psbtUpdateSignGate === 'function') {
            try { _psbtUpdateSignGate(); } catch (_) {}
        }
    } else {
        auditCard.style.display = 'none';
        gatedNotice.style.display = '';
        // Hard-disable the Sign button while the gate is closed. The
        // user must resolve the fingerprint state before they can sign.
        if (signBtn) signBtn.disabled = true;
    }
}

// Called on initial load AND whenever passphrase changes
async function _psbtRenderFingerprintMatch() {
    const area = document.getElementById('psbt-fp-match-area');
    const fpSet = _psbtCachedPsbtFps;

    if (_psbtHwMode) {
        const os = window.SafeKeepOS;
        let cc = null, tz = null;
        try { cc = (os && os.coldcardGetPairing) ? await os.coldcardGetPairing() : null; } catch (_) {}
        try { tz = (os && os.trezorGetPairing) ? await os.trezorGetPairing() : null; } catch (_) {}
        area.textContent = '';
        if (fpSet.size) {
            const line = _psbtEl('div', { style: 'font-size: 0.82rem; color: var(--skb-text-muted); margin-bottom: 0.5rem;' }, 'Keys in this transaction: ');
            Array.from(fpSet).forEach(function (fp) {
                let label = fp;
                if (cc && cc.xfp === fp) label += ' (Coldcard)';
                if (tz && tz.xfp === fp) label += ' (Trezor)';
                line.appendChild(_psbtEl('span', { class: 'psbt-fp-badge' }, label));
                line.appendChild(document.createTextNode(' '));
            });
            area.appendChild(line);
        }
        area.appendChild(_psbtEl('div', { class: 'psbt-alert info' },
            'No seed is loaded. After you check the transaction above, continue to sign it with your ' +
            'hardware wallets, one at a time.'));
        _psbtFpMatchState = { computed: true, noFpData: fpSet.size === 0, hasWildcard: false, matches: true };
        _psbtUpdateAuditGate();
        return;
    }

    if (fpSet.size === 0) {
        area.innerHTML = `<div class="psbt-alert info">No fingerprint data in PSBT — the signer will try all derivation paths.</div>`;
        // No fp declared in the PSBT at all — the audit has nothing to gate
        // against, so let it through. The user still must review outputs.
        _psbtFpMatchState = { computed: true, noFpData: true, hasWildcard: false, matches: false };
        _psbtUpdateAuditGate();
        return;
    }

    // Compute the ACTIVE fingerprint (vault seed + current passphrase)
    let activeFp = '';
    const bip39Lib = window.BtcMath?.bip39;
    const HDKeyLib = window.BtcMath?.HDKey;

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
                const mk = HDKeyLib.fromMasterSeed(seed);
                activeFp = (mk.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0');
                // Zero the seed buffer
                if (seed instanceof Uint8Array) seed.fill(0);
            }
        } catch (e) {
            // Invalid mnemonic or still typing — fall back to dashboard fp
        }
    }

    // Fallback: use dashboard fingerprint (no-passphrase)
    if (!activeFp) {
        activeFp = document.getElementById('dash-fingerprint')?.textContent?.trim() || '';
    }

    // Update the vault FP display to reflect passphrase-derived fp
    if (activeFp && activeFp !== '--------') {
        document.getElementById('psbt-vault-fp').textContent = activeFp;
    }

    const fpList = Array.from(fpSet);
    const hasExactMatch = activeFp && fpList.includes(activeFp);
    const hasWildcard = fpList.includes(PSBT_WILDCARD_FP);
    const matches = hasExactMatch || hasWildcard;

    let html = '<div style="font-size: 0.82rem; color: var(--skb-text-muted); margin-bottom: 0.5rem;">PSBT expects signer(s): ';
    fpList.forEach(fp => {
        const isWildcard = fp === PSBT_WILDCARD_FP;
        const isMatch = activeFp && fp === activeFp;
        if (isWildcard) {
            html += `<span class="psbt-fp-badge" style="background: rgba(255,193,7,0.15); color: #ffc107; border-color: rgba(255,193,7,0.4);">${fp} (wildcard)</span> `;
        } else if (isMatch) {
            html += `<span class="psbt-fp-badge match">${fp} (you)</span> `;
        } else {
            html += `<span class="psbt-fp-badge no-match">${fp}</span> `;
        }
    });
    html += '</div>';

    // Another seed / passphrase, and Force Sign, matter only without a match:
    // then open them (never close what the person opened).
    const _more = document.getElementById('psbt-key-more'), _adv = document.getElementById('psbt-advanced');
    if (!hasExactMatch && !hasWildcard) { if (_more) _more.open = true; if (_adv) _adv.open = true; }
    if (hasExactMatch) {
        html += `<div class="psbt-alert success">Your seed fingerprint matches this PSBT. Ready to sign.</div>`;
    } else if (hasWildcard) {
        html += `<div class="psbt-alert warning">PSBT contains a <strong>wildcard fingerprint (00000000)</strong> — common with Blue Wallet watch-only wallets. The signer will attempt all derivation paths automatically.</div>`;
    } else if (activeFp && activeFp !== '--------') {
        html += `<div class="psbt-alert warning">Your active fingerprint (<strong>${activeFp}</strong>) does not match. Try adding/changing the passphrase, switching key source, or enable "Force Sign" below.</div>`;
    }

    area.innerHTML = html;

    // Update the audit gate with the freshly-computed match state.
    // This is the single point of truth — the gate reads this cached
    // state plus the force-sign checkbox to decide visibility.
    _psbtFpMatchState = {
        computed: true,
        noFpData: false,
        hasWildcard: hasWildcard,
        matches: !!hasExactMatch
    };
    _psbtUpdateAuditGate();
}

// Debounced passphrase change handler — recomputes fingerprint AND re-runs audit
let _psbtPassphraseTimer = null;
function psbtOnPassphraseChanged() {
    clearTimeout(_psbtPassphraseTimer);
    _psbtPassphraseTimer = setTimeout(async () => {
        // Capture the ingest generation BEFORE any async work. If a new
        // PSBT gets ingested while this debounced re-audit is in flight,
        // the generation counter will have advanced and this stale
        // passphrase-change audit must not clobber the new ingest's
        // state — which would produce exactly the intermittent
        // "hijack detected" false positive the user is seeing.
        const myGeneration = _psbtIngestGeneration;

        if (_psbtCachedPsbtFps.size > 0) {
            _psbtRenderFingerprintMatch();
        }
        // Re-audit outputs with new passphrase-derived key
        if (_psbtLoadedBytes && _psbtLastTx) {
            try {
                const bip39Lib = window.BtcMath?.bip39;
                const HDKeyLib = window.BtcMath?.HDKey;
                const btcLib = window.BtcMath?.btcSigner;
                if (!bip39Lib || !HDKeyLib || !btcLib) return;

                let mnemonic = null;
                if (_psbtKeySource === 'vault') {
                    const session = window.SeedSession?.get();
                    if (session?.mnemonic) mnemonic = session.mnemonic;
                } else {
                    const tmp = document.getElementById('psbt-temp-seed-input')?.value?.trim();
                    if (tmp && tmp.split(/\s+/).length >= 12) mnemonic = tmp;
                }
                if (!mnemonic) return;

                const passphrase = document.getElementById('psbt-passphrase')?.value || '';
                const seed = await bip39Lib.mnemonicToSeed(mnemonic, passphrase);
                // Generation check after the await — bail if a new
                // ingest has started while we were deriving.
                if (myGeneration !== _psbtIngestGeneration) {
                    if (seed instanceof Uint8Array) seed.fill(0);
                    return;
                }
                const masterKey = HDKeyLib.fromMasterSeed(seed);
                const myFp = (masterKey.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0');
                if (seed instanceof Uint8Array) seed.fill(0);

                // Re-parse the tx fresh to get clean output state
                const tx = btcLib.Transaction.fromPSBT(_psbtLoadedBytes, { network: PSBT_NETWORK });
                // Final guard before mutating module state.
                if (myGeneration !== _psbtIngestGeneration) return;
                _psbtLastTx = tx;

                const auditResult = _psbtAuditWithSavedWallets(tx, masterKey, myFp);
                if (myGeneration !== _psbtIngestGeneration) return;
                auditResult.unsafeSighashInputs = _psbtUnsafeSighashInputs(tx);   // as when it was loaded
                _psbtLastAuditResult = auditResult;
                // Passphrase change → re-audit → invalidate the diet-PSBT
                // acknowledgment. The user must re-verify the change
                // address and re-click Acknowledge & Proceed.
                _psbtDietAcknowledged = false;

                const reviewHtml = _psbtBuildReviewHtml(tx, auditResult);
                document.getElementById('psbt-review-outputs').innerHTML = reviewHtml.outputsHtml;
                document.getElementById('psbt-review-fee').innerHTML = reviewHtml.feeHtml;
                _psbtShowSigCheck('review', _psbtLoadedBytes).catch(() => {});

                // Passphrase change re-renders the destination cards — the
                // verification state must be re-initialized from scratch so
                // the user is forced to re-tick every box. This is by design:
                // a passphrase change can alter change-detection outcomes,
                // so prior verifications can no longer be trusted.
                _psbtVerifyInit(reviewHtml.destinations || []);
                _psbtRenderVerifyQRs();
                _psbtUpdateSignGate();
            } catch (e) {
                console.log('[PSBT-AUDIT] Re-audit on passphrase change failed:', e.message);
            }
        }
    }, 400);
}


