// ---- SIGN ----

async function psbtDoSign() {
    const btcLib = window.BtcMath?.btcSigner;
    const bip39Lib = window.BtcMath?.bip39;
    const HDKeyLib = window.BtcMath?.HDKey;

    if (!btcLib || !bip39Lib || !HDKeyLib) {
        psbtShowStatus('Crypto libraries not loaded. Rebuild with Vite.', 'error');
        return;
    }
    if (!_psbtLoadedBytes) {
        psbtShowStatus('No PSBT loaded.', 'error');
        return;
    }

    // Backstop for the review gate: never sign (or hand to a hardware wallet)
    // a PSBT whose inputs request a sighash other than DEFAULT/ALL.
    let unsafeSighash;
    try {
        unsafeSighash = _psbtUnsafeSighashInputs(btcLib.Transaction.fromPSBT(_psbtLoadedBytes, { network: PSBT_NETWORK }));
    } catch (e) {
        psbtShowStatus(`Failed to parse PSBT: ${e.message}`, 'error');
        return;
    }
    if (unsafeSighash.length) {
        psbtShowStatus('<strong>SIGNING BLOCKED:</strong> this PSBT asks for a signature type other than SIGHASH_ALL (' +
            unsafeSighash.map(u => 'input ' + u.index + ': ' + _psbtSighashName(u.sighash)).join(', ') + '). Nothing was signed.', 'error');
        return;
    }
    // Backstop for the review gate: never sign when a legacy input's previous
    // transaction doesn't match its txid (its amount, and so the fee, is unproven).
    const prevMismatch = _psbtPrevTxMismatches(btcLib.Transaction.fromPSBT(_psbtLoadedBytes, { network: PSBT_NETWORK }));
    if (prevMismatch.length) {
        psbtShowStatus('<strong>SIGNING BLOCKED:</strong> the previous transaction included for input ' + prevMismatch.join(', ') +
            ' is not the one it spends, so its amount and the fee can’t be trusted. Nothing was signed.', 'error');
        return;
    }

    if (_psbtHwMode) {
        // No seed: hand the reviewed PSBT straight to the hardware-signing step.
        _psbtSignedBytes = _psbtLoadedBytes;
        _psbtRawTxHex = null;
        _psbtCosignMessage = null;
        _psbtTzPpReset();
        _psbtShowExport(0, false);
        const statusEl = document.getElementById('psbt-export-status');
        if (statusEl) {
            statusEl.textContent = '';
            statusEl.appendChild(_psbtEl('div', { class: 'psbt-alert info' },
                'Ready for hardware signing. Plug in one device, sign, then unplug it and plug in the next. ' +
                'When enough signatures are added, scan the QR code with Sparrow.'));
        }
        return;
    }

    const forceSign = document.getElementById('psbt-force-sign')?.checked || false;

    psbtSetStep(3);
    psbtShowStatus('Signing transaction...', 'info');
    document.getElementById('psbt-sign-btn').disabled = true;

    // Small delay to let the UI update
    await new Promise(r => setTimeout(r, 50));

    try {
        // Get the mnemonic
        let mnemonic;
        if (_psbtKeySource === 'vault') {
            const session = window.SeedSession?.get();
            if (!session || !session.mnemonic) throw new Error('No vault seed loaded. Did you create or restore a seed?');
            mnemonic = session.mnemonic;
        } else if (_psbtKeySource === 'seedvault') {
            if (!_psbtCosignVaultSeed || !_psbtCosignVaultSeed.mnemonic) throw new Error('No Seed Vault seed chosen.');
            mnemonic = _psbtCosignVaultSeed.mnemonic;
        } else {
            mnemonic = document.getElementById('psbt-temp-seed-input').value.trim();
            if (!mnemonic) throw new Error('Please enter your temporary seed words.');
            const words = mnemonic.split(/\s+/);
            if (words.length !== 12 && words.length !== 24) throw new Error(`Expected 12 or 24 words, got ${words.length}.`);
            _psbtTempSeed = mnemonic;
        }

        // A Seed Vault seed signs without a passphrase: its fingerprint, the one
        // matched to this transaction's key, is the seed's own.
        const passphrase = _psbtKeySource === 'seedvault' ? '' : (document.getElementById('psbt-passphrase').value || '');

        // Derive master key (passphrase IS included — this is critical for fingerprint match)
        let seed;
        try {
            seed = await bip39Lib.mnemonicToSeed(mnemonic, passphrase);
        } catch (e) {
            throw new Error('Invalid seed phrase (checksum failed).');
        }
        const masterKey = HDKeyLib.fromMasterSeed(seed);
        const myFingerprint = (masterKey.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0');

        // Parse the PSBT
        const tx = btcLib.Transaction.fromPSBT(_psbtLoadedBytes, { network: PSBT_NETWORK });

        // Snapshot raw nonWitnessUtxo blobs from the source bytes BEFORE
        // any signing or finalization touches the in-memory model. We
        // re-inject these post-toPSBT() to satisfy Electrum's broadcast
        // gate. See _psbtInjectNonWitnessUtxos for full rationale.
        // Failure here is non-fatal: a null snapshot just disables the
        // re-injection step; signing proceeds exactly as before.
        const _psbtNonWitnessSnapshot = _psbtSnapshotNonWitnessUtxos(_psbtLoadedBytes);
        if (_psbtNonWitnessSnapshot) {
            console.log(`[PSBT] nonWitnessUtxo snapshot: ${_psbtNonWitnessSnapshot.size} input(s) carry full prev-tx blobs`);
        } else {
            console.log('[PSBT] nonWitnessUtxo snapshot unavailable (parse failed or none present) — re-injection will be a no-op');
        }

        // Snapshot PSBT_GLOBAL_XPUB records from the source bytes. Electrum
        // embeds these and gates broadcast on their presence (keystore-match
        // pre-flight). @scure/btc-signer drops the global xpub map during
        // serialize, so we replay the originals byte-for-byte after toPSBT().
        // See _psbtInjectGlobalXpubs for rationale; same do-no-harm contract.
        const _psbtGlobalXpubSnapshot = _psbtSnapshotGlobalXpubs(_psbtLoadedBytes);
        if (_psbtGlobalXpubSnapshot) {
            console.log(`[PSBT] PSBT_GLOBAL_XPUB snapshot: ${_psbtGlobalXpubSnapshot.length} record(s) captured`);
        } else {
            console.log('[PSBT] PSBT_GLOBAL_XPUB snapshot unavailable (parse failed or none present) — re-injection will be a no-op');
        }

        // Count initial signatures
        const initialSigs = _psbtCountSigs(tx);

        console.log('[PSBT] === SIGNING START ===');
        console.log('[PSBT] My fingerprint:', myFingerprint);
        console.log('[PSBT] Force sign:', forceSign);
        console.log('[PSBT] Has passphrase:', passphrase.length > 0);
        console.log('[PSBT] Input count:', tx.inputs.length);
        console.log('[PSBT] Initial sig count:', initialSigs);

        let signIdxCalls = 0;
        let matchedByFp = 0;
        let totalDerivEntries = 0;

        // ---- FINGERPRINT & PATH RECONCILIATION PASS ----
        // Runs UNCONDITIONALLY before any signing attempt (normal or force).
        // Electrum and watch-only wallets embed dummy fingerprints AND relative
        // derivation paths (e.g. m/0/0 instead of m/84'/0'/0'/0/0). This pass
        // verifies ownership by pubkey derivation, brute-forces the account root
        // for short paths, and overwrites BOTH fingerprint and path in-place so
        // the library's signIdx(HDKey) can derive from our master node.
        {
            const myFpNum = masterKey.fingerprint >>> 0;
            let totalReconciled = 0;
            tx.inputs.forEach((inp, idx) => {
                totalReconciled += _psbtReconcileFp(inp.bip32Derivation, false, masterKey, myFingerprint, myFpNum, idx);
                totalReconciled += _psbtReconcileFp(inp.tapBip32Derivation, true, masterKey, myFingerprint, myFpNum, idx);
            });
            if (totalReconciled > 0) {
                console.log(`[PSBT] Fingerprint reconciliation: patched ${totalReconciled} entries`);
            }
        }

        // ---- APPROACH 1: NORMAL MODE — pass HDKey to signIdx() ----
        // @scure/btc-signer v2 signIdx() natively accepts an HDKey object.
        // It filters bip32Derivation by fingerprint, calls deriveChild()
        // step-by-step with raw path components, verifies pubKey, then signs.
        // This is the cleanest and most correct path for non-force signing.
        if (!forceSign) {
            tx.inputs.forEach((inp, idx) => {
                // Log what we see in this input for diagnostics
                const bip32Entries = _psbtGetDerivEntries(inp.bip32Derivation);
                const tapEntries   = _psbtGetDerivEntries(inp.tapBip32Derivation);
                totalDerivEntries += bip32Entries.length + tapEntries.length;
                console.log(`[PSBT] Input ${idx}: ${bip32Entries.length} bip32 + ${tapEntries.length} tap entries`);
                if (idx === 0 && bip32Entries.length > 0) {
                    const f = bip32Entries[0];
                    const fpHex = _psbtNormalizeFp(f.fingerprint);
                    console.log(`[PSBT] First entry: fp=${fpHex} pathLen=${f.path?.length} match=${fpHex === myFingerprint}`);
                }

                // Silent Payment spend: a P2TR input carrying Sparrow's proprietary
                // 0x1f/0x20 tweak fields. The standard BIP-32 matcher below can't
                // derive its tweaked key (b_spend + t_k), so handle it first.
                try {
                    if (_psbtTrySignSilentPaymentInput(tx, idx, masterKey, myFingerprint)) {
                        signIdxCalls++;
                        matchedByFp++;
                        console.log(`[PSBT] [OK] Silent Payment key-path signed input ${idx}`);
                        return; // next input
                    }
                } catch (spErr) {
                    console.log(`[PSBT] SP-spend sign(input ${idx}) error: ${spErr.message}`);
                }

                // Try HDKey-based signIdx (handles bip32Derivation matching internally)
                try {
                    const signed = tx.signIdx(masterKey, idx);
                    if (signed !== false) {
                        signIdxCalls++;
                        matchedByFp++;
                        console.log(`[PSBT] [OK] signIdx(HDKey, input ${idx}) succeeded`);
                        return; // next input
                    }
                } catch (e) {
                    console.log(`[PSBT] signIdx(HDKey, input ${idx}): ${e.message}`);
                }

                // HDKey mode failed (taproot-only, no bip32Derivation, or wildcard fp) —
                // fall back to manual derivation with raw private key.
                // Also handles PSBT_WILDCARD_FP (00000000) which the library can't match.
                const allEntries = bip32Entries.concat(tapEntries);
                allEntries.forEach((d, entryIdx) => {
                    const fp = _psbtNormalizeFp(d.fingerprint);
                    const isWildcard = fp === PSBT_WILDCARD_FP;
                    if (fp !== myFingerprint && !isWildcard) return;
                    matchedByFp++;
                    if (isWildcard) console.log(`[PSBT] Input ${idx} entry ${entryIdx}: wildcard fp — auto-signing`);
                    if (!d.path || !d.path.length) return;
                    try {
                        let child = masterKey;
                        for (const component of d.path) child = child.deriveChild(component);
                        if (child.privateKey) {
                            tx.signIdx(child.privateKey, idx);
                            signIdxCalls++;
                            console.log(`[PSBT] [OK] Manual signIdx(input ${idx}) path=[${d.path.map(p => (p>>>0).toString(16)).join(',')}]`);
                        }
                    } catch (e) {
                        console.log(`[PSBT] [FAIL] Manual signIdx(input ${idx}): ${e.message}`);
                    }
                });
            });

        // ---- APPROACH 2: FORCE SIGN — bypass fingerprint, use PUBKEY MATCH ----
        // Per the multisig quorum-discovery contract: when fingerprints are
        // ignored, we identify "our" inputs by deriving masterKey along each
        // bip32Derivation entry's path and comparing the resulting child.publicKey
        // BYTE-FOR-BYTE against the entry's recorded pubKey. Only entries that
        // pubkey-match are signed. This is the canonical fallback that works
        // for both single-sig and multisig regardless of how cosigner
        // fingerprints were recorded (00000000, dummy, or stripped entirely).
        } else {
            let multisigInputCount = 0;          // inputs with >=2 bip32Derivation entries (multisig signal)
            let multisigPubkeyMatches = 0;       // entries that matched our derived pubkey
            let multisigPubkeyMismatches = 0;    // entries derived but pubkey didn't match (a cosigner's slot)
            tx.inputs.forEach((inp, idx) => {
                const bip32Entries = _psbtGetDerivEntries(inp.bip32Derivation);
                const tapEntries   = _psbtGetDerivEntries(inp.tapBip32Derivation);
                const allEntries   = bip32Entries.concat(tapEntries);
                totalDerivEntries += allEntries.length;

                const isMultisigInput = allEntries.length >= 2;
                if (isMultisigInput) multisigInputCount++;

                console.log(`[PSBT] Input ${idx}: ${allEntries.length} entries (force mode${isMultisigInput ? ', MULTISIG' : ''})`);

                // Debug: dump first entry structure
                if (idx === 0 && allEntries.length > 0) {
                    const f = allEntries[0];
                    try {
                        console.log('[PSBT] First entry:', JSON.stringify({
                            fp: _psbtNormalizeFp(f.fingerprint),
                            pathLen: f.path?.length,
                            path: f.path?.map(p => (p >>> 0).toString(16)),
                            hasPubKey: !!f.pubKey
                        }));
                    } catch (e) { console.log('[PSBT] (dump failed)'); }
                }

                // No derivation data: brute-force common paths (single-sig only fallback)
                if (allEntries.length === 0) {
                    console.log(`[PSBT] Input ${idx}: No derivation data — brute-forcing common paths`);
                    [44, 49, 84, 86, 48].forEach(purpose => {
                        const bases = (purpose === 48)
                            ? [[0x80000000|purpose, 0x80000000, 0x80000000, 0x80000001],
                               [0x80000000|purpose, 0x80000000, 0x80000000, 0x80000002]]
                            : [[0x80000000|purpose, 0x80000000, 0x80000000]];
                        bases.forEach(basePath => {
                            for (let ch = 0; ch <= 1; ch++) {
                                for (let i = 0; i < 20; i++) {
                                    try {
                                        let child = masterKey;
                                        for (const c of basePath) child = child.deriveChild(c);
                                        child = child.deriveChild(ch);
                                        child = child.deriveChild(i);
                                        if (child.privateKey) {
                                            tx.signIdx(child.privateKey, idx);
                                            signIdxCalls++;
                                        }
                                    } catch (e) { /* expected for non-matching paths */ }
                                }
                            }
                        });
                    });
                    return;
                }

                // Per-entry: derive child = masterKey + path, then PUBKEY-MATCH
                // against entry.pubKey. Only sign when the derived pubkey is
                // byte-equal to the entry's recorded pubkey — this is the
                // multisig quorum-membership test that does NOT depend on fp.
                allEntries.forEach((d, entryIdx) => {
                    const fp = _psbtNormalizeFp(d.fingerprint);
                    if (fp === myFingerprint) matchedByFp++;

                    if (!d.path || !d.path.length) {
                        console.log(`[PSBT] Input ${idx} entry ${entryIdx}: skipped (no path)`);
                        return;
                    }

                    const pathHex = d.path.map(p => (p >>> 0).toString(16));
                    const tag = isMultisigInput ? '[PSBT-MULTISIG]' : '[PSBT]';
                    console.log(`${tag} Input ${idx} entry ${entryIdx}: fp=${fp} path=[${pathHex.join(',')}] myFp=${myFingerprint}`);

                    try {
                        // Derive step-by-step using raw U32 path components (no string parsing!)
                        let child = masterKey;
                        for (const component of d.path) {
                            child = child.deriveChild(component);
                        }

                        // PUBKEY MATCH: this is the critical multisig-discovery check.
                        // Compare derived child.publicKey to entry.pubKey byte-by-byte.
                        // For tap entries, entry.pubKey is the 32-byte x-only key, so we
                        // also accept a match against child.publicKey.slice(1) (drop prefix).
                        let derivedPubMatch = false;
                        if (child.publicKey && d.pubKey) {
                            const derived = child.publicKey;
                            const recorded = d.pubKey;
                            if (derived.length === recorded.length &&
                                derived.every((b, i) => b === recorded[i])) {
                                derivedPubMatch = true;
                            } else if (recorded.length === 32 && derived.length === 33 &&
                                       derived.slice(1).every((b, i) => b === recorded[i])) {
                                derivedPubMatch = true; // x-only taproot match
                            }
                        }

                        if (isMultisigInput) {
                            console.log(`${tag}   quorumMember=${derivedPubMatch} hasPriv=${!!child.privateKey}`);
                            if (derivedPubMatch) multisigPubkeyMatches++;
                            else multisigPubkeyMismatches++;
                        } else {
                            console.log(`[PSBT]   derivedPubMatch=${derivedPubMatch} hasPriv=${!!child.privateKey}`);
                        }

                        // Sign ONLY when pubkey matches. For multisig this avoids
                        // calling signIdx with a cosigner's path (which would derive
                        // OUR key along their path → wrong pubkey → not in redeem
                        // script). For single-sig this is also the safest behavior.
                        // Exception: if entry has no recorded pubKey (very old PSBT
                        // format), fall back to the legacy "sign every path" behavior.
                        const shouldSign = derivedPubMatch || (!d.pubKey && !isMultisigInput);

                        if (shouldSign && child.privateKey) {
                            tx.signIdx(child.privateKey, idx);
                            signIdxCalls++;
                            console.log(`${tag}   [OK] Force signIdx(input ${idx}) succeeded`);
                        } else if (!shouldSign && isMultisigInput) {
                            console.log(`${tag}   [SKIP] Not our quorum slot (cosigner's entry)`);
                        }
                    } catch (e) {
                        console.log(`${tag}   [FAIL] Force signIdx(input ${idx}) FAILED: ${e.message}`);
                    }
                });
            });

            if (multisigInputCount > 0) {
                console.log(`[PSBT-MULTISIG] === QUORUM SUMMARY === inputs=${multisigInputCount} ourSlots=${multisigPubkeyMatches} cosignerSlots=${multisigPubkeyMismatches}`);
            }
        }

        const finalSigs = _psbtCountSigs(tx);
        const added = finalSigs - initialSigs;

        console.log('[PSBT] === SIGNING COMPLETE ===');
        console.log(`[PSBT] signIdx calls: ${signIdxCalls}, sigs before: ${initialSigs}, sigs after: ${finalSigs}, added: ${added}`);
        console.log(`[PSBT] FP matches: ${matchedByFp}/${totalDerivEntries} entries`);

        // Every signature was already in it (from the other signers): there is
        // nothing to sign, so finish it instead of calling it an error.
        if (added === 0 && !_psbtOriginalV2Bytes) {
            const rawHex = _psbtFinalTxHex(_psbtLoadedBytes);
            if (rawHex) {
                if (typeof seed !== 'undefined' && seed instanceof Uint8Array) seed.fill(0);
                if (_psbtKeySource === 'temp') _psbtWipeTempSeed();
                _psbtSignedBytes = _psbtLoadedBytes;
                _psbtRawTxHex = rawHex;
                _psbtCosignMessage = null;
                _psbtShowExport(0, true);
                const statusEl = document.getElementById('psbt-export-status');
                if (statusEl) {
                    statusEl.textContent = '';
                    statusEl.appendChild(_psbtEl('div', { class: 'psbt-alert success' },
                        'This transaction already had every signature it needs, so SafeKeep added none. It\u2019s ready to broadcast.'));
                }
                return;
            }
        }

        if (added === 0) {
            // Detect multisig: any input has 2+ bip32Derivation entries
            // (each entry corresponds to one cosigner's view of that input).
            let hasMultisigInput = false;
            let maxEntriesPerInput = 0;
            tx.inputs.forEach(inp => {
                const ents = _psbtGetDerivEntries(inp.bip32Derivation).length
                           + _psbtGetDerivEntries(inp.tapBip32Derivation).length;
                if (ents >= 2) hasMultisigInput = true;
                if (ents > maxEntriesPerInput) maxEntriesPerInput = ents;
            });

            // ----------------------------------------------------------------
            // Error-message decision tree (most-specific-first ordering):
            //
            //   1. signIdxCalls>0 AND initialSigs>0 → "already signed" by us
            //      (library recognized our key, refused to append duplicate sig)
            //   2. multisig + forceSign + no sigs   → quorum mismatch, not our wallet
            //   3. multisig + fp mismatch + !force  → cosigner fps stripped (Diet PSBT)
            //   4. single-sig + fp mismatch         → wrong seed/passphrase
            //   5. signIdxCalls>0 (no prior sigs)   → derived pubkey ≠ input script
            //   6. initialSigs>0 (no calls ran)     → other co-signer signed; our key not recognized
            //   7. else                             → no derivation data
            //
            // Branches 1, 6 are NEW (split out of the old generic
            // "X signIdx calls ran but sig count didn't change" copy).
            // Default error prefix is "No signatures added." but branch 1
            // overrides it to "No new signatures added." per the friendlier
            // already-signed phrasing.
            // ----------------------------------------------------------------
            let hint = '';
            let errPrefix = 'No signatures added.';

            if (signIdxCalls > 0 && initialSigs > 0) {
                // -------- BRANCH 1: ALREADY SIGNED --------
                // signIdx ran (our key was recognized) AND the PSBT already
                // contained signatures before this attempt. The signing
                // library refused to append a duplicate, producing a
                // net-zero change in the sig count. This is the canonical
                // "you've already signed this — try a different cosigner"
                // case. Phrasing aimed at the multisig-coordinator workflow
                // because that's where the duplicate-sign confusion bites.
                errPrefix = 'No new signatures added.';
                if (hasMultisigInput) {
                    hint = ' This seed\'s signature is already present on the transaction. ' +
                        'If you are completing a multisignature transaction, please load a ' +
                        'different co-signer\'s seed phrase to add the next signature.';
                } else {
                    hint = ' This seed\'s signature is already present on the transaction. ' +
                        'No further action needed — this single-sig PSBT is fully signed by you. ' +
                        'Use "Export Signed PSBT" or "Broadcast Raw Tx" below to send it.';
                }
            } else if (hasMultisigInput && forceSign) {
                // -------- BRANCH 2: MULTISIG QUORUM MISMATCH (force) --------
                // Force-sign engaged but still no sigs on a multisig PSBT —
                // we are NOT one of the cosigners (or our path is wrong).
                hint = ' Multisig quorum mismatch — Force Sign attempted pubkey-match against ' +
                    maxEntriesPerInput + ' cosigner slot(s) per input but none of them derived to your seed (fp ' +
                    myFingerprint + '). This wallet was created with a different cosigner set, ' +
                    'OR your derivation path differs from the wallet config. Verify: (1) you are using ' +
                    'the correct seed for this multisig, (2) the script type (BIP-48 P2WSH vs P2SH-P2WSH) ' +
                    'matches, (3) account index is correct. See [PSBT-MULTISIG] console logs for per-slot decisions.';
            } else if (hasMultisigInput && totalDerivEntries > 0 && matchedByFp === 0 && !forceSign) {
                // -------- BRANCH 3: MULTISIG FP MISMATCH (non-force) --------
                // Multisig + fingerprint mismatch in non-force mode (e.g.
                // Diet PSBT or stripped fps).
                hint = ' Multisig PSBT — none of the ' + maxEntriesPerInput +
                    ' cosigner fingerprints per input matched yours (' + myFingerprint + '). ' +
                    'Either this is a Diet PSBT with cosigner fingerprints stripped, or you are not ' +
                    'a cosigner of this wallet. Try enabling "Force Sign by Pubkey Match" to ' +
                    'attempt pubkey-match against each quorum slot.';
            } else if (totalDerivEntries > 0 && matchedByFp === 0 && !forceSign) {
                // -------- BRANCH 4: SINGLE-SIG FP MISMATCH --------
                hint = ' Fingerprint mismatch — your seed\'s fingerprint (' + myFingerprint + ') didn\'t match any PSBT entry. Try enabling "Force Sign by Pubkey Match" or check your passphrase.';
            } else if (signIdxCalls > 0) {
                // -------- BRANCH 5: PUBKEY-SCRIPT MISMATCH --------
                // signIdx ran but no sigs landed AND no pre-existing sigs.
                // The derived pubkey didn't match the input's expected
                // script (e.g. wrong purpose/derivation, or a Coldcard-style
                // PSBT where input.witnessScript references a different
                // multisig set). Keep the technical phrasing here because
                // this case is genuinely rare and dev-grade.
                hint = ` ${signIdxCalls} signIdx call(s) ran but sig count didn't change. ` +
                    'The derived pubkey may not match the input\'s script. Check console logs for details.';
            } else if (initialSigs > 0) {
                // -------- BRANCH 6: TX HAS OTHER-SIGNER SIGS, OUR KEY NOT RECOGNIZED --------
                // signIdxCalls === 0 means our key never matched any input's
                // bip32Derivation, but the PSBT does already carry signatures.
                // This is "another co-signer signed but you are not recognized
                // as a co-signer of this wallet."
                hint = ` Transaction already has ${initialSigs} signature(s) from another co-signer, ` +
                    'but YOUR seed wasn\'t recognized on any input. Load the correct seed phrase ' +
                    'for this wallet, double-check your passphrase, or enable "Force Sign by Pubkey Match" ' +
                    'to attempt pubkey-match against each quorum slot.';
            } else {
                // -------- BRANCH 7: NO DERIVATION DATA --------
                hint = ' No derivation entries found or all paths failed. Check console for [PSBT] logs.';
            }
            // Multisig, and this seed has already signed it (it came back from
            // the coordinator for the next signature): go to the signed screen,
            // where the co-signing card offers the next signer (a Seed Vault
            // seed, the Coldcard, the Trezor), instead of a dead end.
            if (signIdxCalls > 0 && initialSigs > 0 && hasMultisigInput) {
                if (typeof seed !== 'undefined' && seed instanceof Uint8Array) seed.fill(0);
                if (_psbtKeySource === 'temp') _psbtWipeTempSeed();
                _psbtSignedBytes = _psbtLoadedBytes;
                _psbtRawTxHex = null;
                _psbtCosignMessage = null;
                _psbtShowExport(0, false);
                const st = _psbtSigningStatus(_psbtSignedBytes);
                const statusEl = document.getElementById('psbt-export-status');
                if (statusEl) {
                    statusEl.textContent = '';
                    statusEl.appendChild(_psbtEl('div', { class: 'psbt-alert info' },
                        'This seed has already signed this transaction' +
                        (st && !st.single ? ' (' + Math.min(st.signed, st.required) + ' of ' + st.required + ' signatures)' : '') +
                        '. Add the next signature below, with a Seed Vault seed, the Coldcard or the Trezor, ' +
                        'or send it back to your wallet for the next signer.'));
                }
                return;
            }
            // Always surface a clean alert as well (not just throw) so the
            // "dead button" feel is replaced with explicit feedback.
            try { console.error('[PSBT] SIGN FAILED: ' + errPrefix + hint); } catch (e) {}
            throw new Error(errPrefix + hint);
        }

        // ---- WITNESS CONTEXT RECONSTRUCTION ----
        // Electrum watch-only PSBTs may omit witnessUtxo for SegWit inputs.
        // Without it, finalization can't build the correct witness stack.
        // For each signed input, if witnessUtxo is missing, derive the script
        // from the signing pubkey and reconciled derivation path.
        console.log('[PSBT] === WITNESS CONTEXT PASS ===');
        let witnessPatched = 0;
        tx.inputs.forEach((inp, idx) => {
            // Skip if witnessUtxo is already present
            if (inp.witnessUtxo) {
                console.log(`[PSBT] Input ${idx}: witnessUtxo present (${inp.witnessUtxo.amount} sat)`);
                return;
            }
            // Skip if this is a legacy input with nonWitnessUtxo
            if (inp.nonWitnessUtxo) {
                console.log(`[PSBT] Input ${idx}: nonWitnessUtxo present (legacy)`);
                return;
            }

            // No UTXO context — try to reconstruct from bip32Derivation
            const bip32Entries = _psbtGetDerivEntries(inp.bip32Derivation);
            const tapEntries = _psbtGetDerivEntries(inp.tapBip32Derivation);

            // Try bip32Derivation first (SegWit, Nested SegWit, Legacy)
            for (const d of bip32Entries) {
                if (!d.path || !d.path.length || !d.pubKey) continue;
                const fp = _psbtNormalizeFp(d.fingerprint);
                if (fp !== myFingerprint) continue;

                try {
                    // Derive the child key to get the pubkey
                    let child = masterKey;
                    for (const c of d.path) child = child.deriveChild(c);
                    if (!child.publicKey) continue;

                    const pubkey = child.publicKey;
                    // Determine script type from purpose index in path
                    // path[0] is the purpose (hardened): 0x80000054 = 84', 0x80000031 = 49', 0x8000002C = 44'
                    const purpose = (d.path[0] & 0x7FFFFFFF);

                    if (purpose === 84) {
                        // P2WPKH — witnessUtxo with the wpkh script
                        const p2 = btcLib.p2wpkh(pubkey);
                        // We need the amount — check if the PSBT has it elsewhere
                        // @scure/btc-signer stores amounts in inp.witnessUtxo.amount or as a separate field
                        // Since we don't have the amount, use the input's index in the previous tx
                        // The library may accept amount: 0n for signing purposes during finalization
                        // but we need to try reading it from the partially-signed state
                        const amt = _psbtGetInputAmount(inp);
                        tx.updateInput(idx, {
                            witnessUtxo: { script: p2.script, amount: BigInt(amt) }
                        });
                        witnessPatched++;
                        console.log(`[PSBT] [OK] Input ${idx}: reconstructed P2WPKH witnessUtxo (${amt} sat)`);
                    } else if (purpose === 49) {
                        // P2SH-P2WPKH — witnessUtxo + redeemScript
                        const inner = btcLib.p2wpkh(pubkey);
                        const outer = btcLib.p2sh(inner);
                        const amt = _psbtGetInputAmount(inp);
                        tx.updateInput(idx, {
                            witnessUtxo: { script: outer.script, amount: BigInt(amt) },
                            redeemScript: inner.script
                        });
                        witnessPatched++;
                        console.log(`[PSBT] [OK] Input ${idx}: reconstructed P2SH-P2WPKH witnessUtxo + redeemScript (${amt} sat)`);
                    } else if (purpose === 44) {
                        // Legacy P2PKH — needs nonWitnessUtxo (full prev tx) which we can't reconstruct
                        // The library should handle this without witnessUtxo; skip
                        console.log(`[PSBT] Input ${idx}: P2PKH (legacy) — nonWitnessUtxo required but not reconstructable`);
                    } else {
                        console.log(`[PSBT] Input ${idx}: unknown purpose ${purpose} — skipping witnessUtxo reconstruction`);
                    }
                    break; // one reconstruction per input
                } catch (e) {
                    console.log(`[PSBT] Input ${idx}: witnessUtxo reconstruction failed: ${e.message}`);
                }
            }

            // Try tapBip32Derivation (Taproot P2TR)
            if (!inp.witnessUtxo && tapEntries.length > 0) {
                for (const d of tapEntries) {
                    if (!d.path || !d.path.length || !d.pubKey) continue;
                    const fp = _psbtNormalizeFp(d.fingerprint);
                    if (fp !== myFingerprint) continue;

                    try {
                        let child = masterKey;
                        for (const c of d.path) child = child.deriveChild(c);
                        if (!child.publicKey) continue;

                        const pubkey = child.publicKey;
                        // x-only key for taproot
                        const xOnly = pubkey.length === 33 ? pubkey.slice(1) : pubkey;
                        const p2 = btcLib.p2tr(xOnly);
                        const amt = _psbtGetInputAmount(inp);
                        tx.updateInput(idx, {
                            witnessUtxo: { script: p2.script, amount: BigInt(amt) }
                        });
                        witnessPatched++;
                        console.log(`[PSBT] [OK] Input ${idx}: reconstructed P2TR witnessUtxo (${amt} sat)`);
                        break;
                    } catch (e) {
                        console.log(`[PSBT] Input ${idx}: P2TR witnessUtxo reconstruction failed: ${e.message}`);
                    }
                }
            }
        });
        if (witnessPatched > 0) {
            console.log(`[PSBT] Witness context: patched ${witnessPatched} inputs`);
        }

        // ---- CAPTURE SIGNED (NOT-YET-FINALIZED) PSBT FOR v2 MERGE ----
        // finalize() below replaces the partial-sig fields (0x02/0x13/0x14) with
        // final scriptSig/witness, so for the BIP-375 v2 export path we snapshot
        // the signed PSBT here, while the partial sigs are still present.
        let _signedV0ForMerge = null;
        try {
            _signedV0ForMerge = tx.toPSBT();
        } catch (e) {
            console.log('[PSBT] Could not snapshot pre-finalize PSBT for v2 merge:', e.message);
        }

        // ---- FINALIZATION ----
        // Try per-input finalization first for better diagnostics, then
        // fall back to bulk finalize() if per-input isn't available.
        let isFinalized = false;
        _psbtRawTxHex = null;
        let finalizedCount = 0;
        let finalizeErrors = [];

        // An input with a signature that doesn't match isn't finalized
        // (NONCE_CHECK_DESIGN.md): the network would reject it.
        let _sigBad = new Set();
        try { _sigBad = new Set(((_psbtCheckSignatures(_signedV0ForMerge || tx.toPSBT()) || {}).invalid || []).map((x) => x.input)); } catch (_) {}

        // Per-input finalization with individual error handling
        for (let i = 0; i < tx.inputs.length; i++) {
            if (_sigBad.has(i)) { finalizeErrors.push({ idx: i, msg: 'a signature doesn\'t match the transaction' }); continue; }
            try {
                tx.finalizeIdx(i);
                finalizedCount++;
                console.log(`[PSBT] [OK] Finalized input ${i}`);
            } catch (e) {
                // finalizeIdx may not exist in all versions; fall back
                if (e.message && e.message.includes('is not a function')) {
                    console.log('[PSBT] finalizeIdx not available — falling back to bulk finalize()');
                    finalizedCount = -1; // signal to use bulk
                    break;
                }
                finalizeErrors.push({ idx: i, msg: e.message });
                console.log(`[PSBT] [FAIL] Finalize input ${i}: ${e.message}`);
            }
        }

        // Fall back to bulk finalize if per-input isn't available
        if (finalizedCount === -1) {
            try {
                tx.finalize();
                finalizedCount = tx.inputs.length;
                console.log('[PSBT] Bulk finalize() succeeded');
            } catch (e) {
                console.log(`[PSBT] Bulk finalize() failed: ${e.message}`);
                finalizeErrors.push({ idx: -1, msg: e.message });
            }
        }

        isFinalized = (finalizedCount > 0 && finalizeErrors.length === 0);
        console.log(`[PSBT] Finalization: ${finalizedCount}/${tx.inputs.length} inputs, ${finalizeErrors.length} errors`);

        // ---- RAW TX EXTRACTION ----
        if (isFinalized) {
            try {
                const rawBytes = tx.extract();
                _psbtRawTxHex = Array.from(rawBytes).map(b => b.toString(16).padStart(2, '0')).join('');

                // ---- VERSION & LOCKTIME STANDARDNESS ----
                // Bitcoin network rejects version < 1 or > 2. Most wallets use version 2
                // (BIP-68 relative locktime support). The version is the first 4 bytes LE.
                // The locktime is the last 4 bytes LE.
                if (_psbtRawTxHex.length >= 16) {
                    const rawArr = rawBytes;
                    const version = rawArr[0] | (rawArr[1] << 8) | (rawArr[2] << 16) | (rawArr[3] << 24);
                    const ltOff = rawArr.length - 4;
                    const locktime = rawArr[ltOff] | (rawArr[ltOff+1] << 8) | (rawArr[ltOff+2] << 16) | (rawArr[ltOff+3] << 24);
                    console.log(`[PSBT] Raw tx version=${version}, locktime=${locktime}, size=${rawBytes.length} bytes`);

                    if (version < 1 || version > 2) {
                        console.warn(`[PSBT] [WARN] Non-standard version ${version} — some nodes may reject this tx`);
                    }
                }

                console.log(`[PSBT] [OK] Raw tx extracted: ${rawBytes.length} bytes, ${_psbtRawTxHex.length} hex chars`);
            } catch (e) {
                console.log(`[PSBT] Raw tx extraction failed: ${e.message}`);
                _psbtRawTxHex = null;
            }
        } else {
            console.log('[PSBT] Not fully finalized — raw tx not extracted');
        }

        // Always save the signed PSBT (even if finalization failed)
        _psbtSignedBytes = tx.toPSBT();

        // ---- nonWitnessUtxo RE-INJECTION ----
        // The library serializer drops PSBT_IN_NON_WITNESS_UTXO once
        // final_script_witness is set. Electrum's broadcast pre-flight
        // requires this field on every SegWit input (CVE-2020-14199
        // hardening). Re-inject the original prev-tx blobs we captured
        // above, byte-for-byte. This pass is purely additive: it does
        // not modify, remove, or reorder any other field. If anything
        // here goes wrong (parse error, exception), we silently keep
        // the library output unchanged — no regression for Sparrow,
        // Nunchuk, BlueWallet, or any other accepting wallet.
        try {
            if (_psbtNonWitnessSnapshot && _psbtNonWitnessSnapshot.size > 0) {
                const injected = _psbtInjectNonWitnessUtxos(_psbtSignedBytes, _psbtNonWitnessSnapshot);
                if (injected && injected.length > 0) {
                    _psbtSignedBytes = injected;
                    console.log(`[PSBT] [OK] nonWitnessUtxo re-injection: ${_psbtNonWitnessSnapshot.size} blob(s) restored, output size ${injected.length} bytes`);
                } else {
                    console.log('[PSBT] nonWitnessUtxo re-injection: no-op (library already preserved fields, or snapshot empty)');
                }
            }
        } catch (injectErr) {
            console.log(`[PSBT] nonWitnessUtxo re-injection caught error (using library output unchanged): ${injectErr.message}`);
        }

        // ---- PSBT_GLOBAL_XPUB RE-INJECTION ----
        // Independent try/catch: a failure here must not roll back the
        // nonWitnessUtxo restoration above. Same do-no-harm contract: pure
        // additive splice into the global section, only inserts entries
        // missing from the library output, falls back to the unchanged
        // _psbtSignedBytes on any exception.
        try {
            if (_psbtGlobalXpubSnapshot && _psbtGlobalXpubSnapshot.length > 0) {
                const injected = _psbtInjectGlobalXpubs(_psbtSignedBytes, _psbtGlobalXpubSnapshot);
                if (injected && injected.length > 0) {
                    _psbtSignedBytes = injected;
                    console.log(`[PSBT] [OK] PSBT_GLOBAL_XPUB re-injection: ${_psbtGlobalXpubSnapshot.length} record(s) restored, output size ${injected.length} bytes`);
                } else {
                    console.log('[PSBT] PSBT_GLOBAL_XPUB re-injection: no-op (library already preserved records, or snapshot empty)');
                }
            }
        } catch (injectErr) {
            console.log(`[PSBT] PSBT_GLOBAL_XPUB re-injection caught error (using library output unchanged): ${injectErr.message}`);
        }

        // ---- v2 EXPORT: merge signatures back into the original v2 envelope ----
        // BIP-375 mandates PSBTv2 for Silent Payment transactions; Sparrow refuses
        // to merge signatures from a v0 PSBT. When this PSBT arrived as v2 we
        // downgraded it to sign, so now lift our signatures out of the signed v0
        // and splice them into the saved original v2 envelope (which legally keeps
        // the 0x09/0x0a SP fields) and export THAT. Fail closed: on any error we
        // surface it and do NOT hand back the v0 (which Sparrow would reject).
        let mergeFailed = '';
        if (_psbtOriginalV2Bytes) {
            try {
                if (!_signedV0ForMerge) throw new Error('pre-finalize signed PSBT was not captured');
                // _psbtLoadedBytes is the pre-sign downgraded v0 (it carries the
                // BIP-375 0x1d/0x1e proofs that signIdx strips from the signed v0).
                const mergedV2 = _psbtMergeSignaturesIntoV2(_signedV0ForMerge, _psbtOriginalV2Bytes, _psbtLoadedBytes);
                if (!mergedV2 || mergedV2.length === 0) throw new Error('merge produced empty output');
                _psbtSignedBytes = mergedV2;
                _psbtRawTxHex = null; // a not-yet-finalized v2 cannot extract a broadcastable raw tx
                console.log(`[PSBT] [OK] Merged signatures into original v2 envelope for export (${mergedV2.length} bytes)`);
            } catch (mergeErr) {
                console.error('[PSBT] v2 signature merge failed:', mergeErr.message);
                mergeFailed = mergeErr.message || 'unknown error';
            }
        }

        // Paranoid wipe: zero the seed buffer
        if (seed instanceof Uint8Array) {
            seed.fill(0);
        }

        // Wipe temporary seed from memory immediately after signing
        if (_psbtKeySource === 'temp') {
            _psbtWipeTempSeed();
        }

        // Nothing usable to export: stay on the review, and say so.
        if (mergeFailed) {
            _psbtSignedBytes = null;
            _psbtRawTxHex = null;
            psbtSetStep(2);
            psbtShowStatus(
                '<strong>EXPORT BLOCKED:</strong> the transaction was signed, but its signatures ' +
                'could not be repackaged into the PSBT v2 format your wallet needs, so there is nothing to export. ' +
                'Create the transaction again in your wallet. Details: ' + _psbtEscape(mergeFailed),
                'error'
            );
            return;
        }

        // Transition to export phase
        _psbtShowExport(added, isFinalized);

    } catch (err) {
        psbtShowStatus(`Signing error: ${err.message}`, 'error');
        psbtSetStep(2);
    } finally {
        document.getElementById('psbt-sign-btn').disabled = false;
    }
}

function _psbtCountSigs(tx) {
    let count = 0;
    tx.inputs.forEach(inp => {
        if (inp.partialSig) {
            if (inp.partialSig instanceof Map) count += inp.partialSig.size;
            else if (Array.isArray(inp.partialSig)) count += inp.partialSig.length;
            else count += Object.keys(inp.partialSig).length;
        }
        if (inp.tapKeySig) count++;
        if (inp.tapScriptSig) {
            if (inp.tapScriptSig instanceof Map) count += inp.tapScriptSig.size;
            else if (Array.isArray(inp.tapScriptSig)) count += inp.tapScriptSig.length;
            else count += Object.keys(inp.tapScriptSig).length;
        }
        if (inp.finalScriptWitness?.length > 0) count++;
        if (inp.finalScriptSig?.length > 0) count++;
    });
    return count;
}

// ===========================================================================
// SIGHASH POLICY — only sign with SIGHASH_DEFAULT (0x00) or SIGHASH_ALL (0x01)
// ===========================================================================
// Any other sighash type (NONE, SINGLE, or an ANYONECANPAY variant) produces a
// signature that does not commit to every input and output, so whoever holds
// the signature can change the transaction afterwards, e.g. redirect the
// outputs. A PSBT can request such a type per input (PSBT_IN_SIGHASH_TYPE).
// btc-signer's signIdx already refuses them by default; the Silent Payment
// signer below signs directly and must check for itself, and the review gate
// blocks these PSBTs up front with no Force Sign override.
const _PSBT_SAFE_SIGHASH = [0x00, 0x01];

function _psbtSighashIsSafe(sighashType) {
    return sighashType === undefined || sighashType === null || _PSBT_SAFE_SIGHASH.includes(sighashType);
}

function _psbtSighashName(sighashType) {
    const base = { 0x00: 'DEFAULT', 0x01: 'ALL', 0x02: 'NONE', 0x03: 'SINGLE' }[sighashType & 0x7f];
    const name = base ? 'SIGHASH_' + base + ((sighashType & 0x80) ? '|ANYONECANPAY' : '') : 'unknown';
    return name + ' (0x' + (sighashType >>> 0).toString(16).padStart(2, '0') + ')';
}

// Returns [{ index, sighash }] for every input that requests an unsafe sighash type.
function _psbtUnsafeSighashInputs(tx) {
    const out = [];
    (tx.inputs || []).forEach((inp, index) => {
        if (inp && !_psbtSighashIsSafe(inp.sighashType)) out.push({ index, sighash: inp.sighashType });
    });
    return out;
}

// ===========================================================================
// SILENT PAYMENT SPEND — sign a P2TR input whose key is B_spend + t_k·G
// ===========================================================================
// Sparrow signals a Silent Payment input to spend with two proprietary PSBT
// input fields (confirmed via diagnostic capture of a real Sparrow SP spend):
//   0x1f : key = 33-byte base spend pubkey B_spend ; value = fp(4, big-endian)
//          || derivation path (one little-endian uint32 per level)
//   0x20 : value = 32-byte scalar tweak t_k
// The spending key is d = (b_spend + t_k) mod n — the BIP-352 tweak t_k plays
// the role a BIP-341 taptweak plays for an ordinary taproot key-path spend, so
// d·G is the taproot OUTPUT key directly (no extra tweak). We derive b_spend
// along the path, form d, confirm d·G is the output key, then produce a BIP-340
// key-path Schnorr signature over the BIP-341 sighash and set PSBT_IN_TAP_KEY_SIG.
// btc-signer's signIdx can't do this (it requires tapInternalKey and re-applies
// a taptweak), so we sign directly. Validated end-to-end in test-sp-spend.mjs.
//
// Returns true if it signed this input; false if the input is not a Silent
// Payment input for this seed. Throws only on an internal/crypto error.
function _psbtTrySignSilentPaymentInput(tx, idx, masterKey, myFingerprint) {
    const inp = tx.inputs[idx];
    const script = inp && inp.witnessUtxo && inp.witnessUtxo.script;
    // must be a P2TR key-path output: OP_1 (0x51) PUSH32 (0x20) <32-byte x-only>
    if (!script || script.length !== 34 || script[0] !== 0x51 || script[1] !== 0x20) return false;
    const unk = inp.unknown;
    if (!Array.isArray(unk) || !unk.length) return false;

    // btc-signer parses unknown fields as [ {type, key}, value ] tuples.
    let baseSpendPub = null, fpPath = null, tweak = null;
    for (const pair of unk) {
        const k = pair && pair[0];
        const v = pair && pair[1];
        if (!k || typeof k.type !== 'number') continue;
        if (k.type === 0x1f) { baseSpendPub = k.key; fpPath = v; }
        else if (k.type === 0x20) { tweak = v; }
    }
    if (!fpPath || !tweak) return false; // not a Silent Payment input
    if (tweak.length !== 32) { console.log(`[PSBT] SP input ${idx}: tweak (0x20) is ${tweak.length}B, expected 32`); return false; }
    if (fpPath.length < 4 || (fpPath.length - 4) % 4 !== 0) { console.log(`[PSBT] SP input ${idx}: malformed fp/path (0x1f) len=${fpPath.length}`); return false; }

    const SP = window.SilentPayments;
    const schnorr = window.BtcMath && window.BtcMath.schnorr;
    if (!SP || !SP._internal || !schnorr) throw new Error('Silent Payments / schnorr unavailable for SP spend');
    const I = SP._internal;

    // Fingerprint gate (big-endian fp in the 0x1f value; 00000000 = wildcard).
    const entryFp = ((fpPath[0] << 24) | (fpPath[1] << 16) | (fpPath[2] << 8) | fpPath[3]) >>> 0;
    const myFpNum = (masterKey.fingerprint >>> 0);
    if (entryFp !== myFpNum && entryFp !== 0x00000000) {
        console.log(`[PSBT] SP input ${idx}: fp ${entryFp.toString(16).padStart(8, '0')} != mine ${myFpNum.toString(16).padStart(8, '0')} — not ours`);
        return false;
    }

    // Parse the little-endian uint32 path components after the 4-byte fp.
    const path = [];
    for (let o = 4; o + 4 <= fpPath.length; o += 4) {
        path.push(((fpPath[o]) | (fpPath[o + 1] << 8) | (fpPath[o + 2] << 16) | (fpPath[o + 3] << 24)) >>> 0);
    }

    // Derive the base spend private key b_spend.
    let child = masterKey;
    try { for (const c of path) child = child.deriveChild(c); }
    catch (e) { console.log(`[PSBT] SP input ${idx}: derive failed: ${e.message}`); return false; }
    if (!child.privateKey) { console.log(`[PSBT] SP input ${idx}: no private key after derivation`); return false; }
    // Sanity: derived pubkey must equal the field-0x1f base spend pubkey.
    if (baseSpendPub && baseSpendPub.length === 33) {
        const dp = child.publicKey;
        let same = dp.length === baseSpendPub.length;
        if (same) for (let i = 0; i < dp.length; i++) if (dp[i] !== baseSpendPub[i]) { same = false; break; }
        if (!same) { console.log(`[PSBT] SP input ${idx}: derived pubkey != base spend pubkey (0x1f) — not ours`); return false; }
    }

    // d = (b_spend + t_k) mod n
    const d = I.modN(I.bytesToNumberBE(child.privateKey) + I.bytesToNumberBE(tweak));
    if (d === 0n) { console.log(`[PSBT] SP input ${idx}: tweaked key is zero`); return false; }
    const dBytes = I.numberToBytesBE(d, 32);

    // Confirm d·G is the taproot output key BEFORE signing (fail closed).
    const dXonly = I.G.multiply(d).toBytes(true).slice(1);
    const outXonly = script.slice(2, 34);
    let keyOK = dXonly.length === outXonly.length;
    if (keyOK) for (let i = 0; i < dXonly.length; i++) if (dXonly[i] !== outXonly[i]) { keyOK = false; break; }
    if (!keyOK) { console.log(`[PSBT] SP input ${idx}: tweaked key does not match output key — refusing to sign`); return false; }

    // BIP-341 key-path sighash, then BIP-340 Schnorr signature (NO extra taptweak).
    // Refuse any sighash type that would not cover every input and output.
    if (!_psbtSighashIsSafe(inp.sighashType)) {
        throw new Error(`SP input ${idx} requests ${_psbtSighashName(inp.sighashType)}; only SIGHASH_DEFAULT or SIGHASH_ALL is signed`);
    }
    const sighashType = (inp.sighashType !== undefined && inp.sighashType !== null) ? inp.sighashType : 0x00; // DEFAULT
    const prevOutScript = tx.inputs.map(i => i.witnessUtxo && i.witnessUtxo.script);
    const amount = tx.inputs.map(i => i.witnessUtxo && i.witnessUtxo.amount);
    if (prevOutScript.some(s => !s) || amount.some(a => a === undefined || a === null)) {
        throw new Error('SP spend needs witnessUtxo (script + amount) on every input for the taproot sighash');
    }
    const hash = tx.preimageWitnessV1(idx, prevOutScript, sighashType, amount);
    const sig64 = schnorr.sign(hash, dBytes);
    let tapKeySig = sig64;
    if (sighashType !== 0x00) { tapKeySig = new Uint8Array(65); tapKeySig.set(sig64, 0); tapKeySig[64] = sighashType; }
    tx.updateInput(idx, { tapKeySig: tapKeySig }, true);
    return true;
}

function _psbtFormatPath(path) {
    if (typeof path === 'string') return path;
    // Array format [0x80000054, 0x80000000, ...] → "m/84'/0'/0'/..."
    if (Array.isArray(path)) {
        return 'm/' + path.map(p => {
            const val = p >>> 0;
            return val >= 0x80000000
                ? `${val - 0x80000000}'`
                : `${val}`;
        }).join('/');
    }
    return String(path);
}


// ---- PARANOID MEMORY WIPE ----

function _psbtWipeTempSeed() {
    // Overwrite the string variable
    if (_psbtTempSeed) {
        // Strings are immutable in JS, but we can at least null the reference
        // and overwrite the textarea to prevent DOM-level extraction
        _psbtTempSeed = null;
    }

    // Wipe the hidden backing-store textarea by filling with blanks
    // then clearing (forces the browser to release the old string).
    const ta = document.getElementById('psbt-temp-seed-input');
    if (ta && ta.value) {
        const len = ta.value.length;
        ta.value = ' '.repeat(len);
        ta.value = '';
    }

    // Wipe every cell of the predictive grid with the same
    // overwrite-then-clear pattern so no plaintext word survives
    // in the DOM.
    if (typeof ptmp_clearAll === 'function') {
        ptmp_clearAll();
    }
}


