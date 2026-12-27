async function arm_deriveWallet() {
    const session = window.SeedSession?.get();
    const mnemonic = _armOverrideMnemonic || (session && session.mnemonic);
    if (!mnemonic) return;

    const xpubEl = document.getElementById('arm-xpub');
    const pathEl = document.getElementById('arm-path');
    const addrBody = document.getElementById('arm-addr-body');

    xpubEl.style.color = '';
    addrBody.innerHTML = '';

    if (!_descPassphraseConfirmed('arm-passphrase')) {
        xpubEl.textContent = 'Confirm the passphrase above to see this wallet.';
        const ppFpPanel = document.getElementById('arm-pp-fingerprint');
        if (ppFpPanel) ppFpPanel.style.display = 'none';
        return;
    }
    xpubEl.textContent = 'Calculating...';

    try {
        const { bip39, HDKey, btcSigner } = window.BtcMath;
        if (!bip39 || !HDKey || !btcSigner) throw new Error('Crypto libraries not available');

        const passphrase = _armPassphrase();
        const pathType = document.getElementById('arm-derivation').value;
        const walletType = document.getElementById('arm-wallet-type').value;
        const keyFormat = document.getElementById('arm-key-format').value;

        // SLIP-132 version bytes for different address types
        const slip132Single = {
            '84': { private: 0x04b2430c, public: 0x04b24746 }, // zpub
            '49': { private: 0x049d7878, public: 0x049d7cb2 }, // ypub
            '44': { private: 0x0488ade4, public: 0x0488b21e }, // xpub
            '86': { private: 0x0488ade4, public: 0x0488b21e }  // xpub (taproot has no special prefix)
        };
        // BIP-48 multi-sig SLIP-132 version bytes
        const slip132Multi = {
            '84': { private: 0x02aa7a99, public: 0x02aa7ed3 }, // Zpub (Native SegWit P2WSH)
            '49': { private: 0x0295b005, public: 0x0295b43f }, // Ypub (Nested P2SH-P2WSH)
            '44': { private: 0x0488ade4, public: 0x0488b21e }, // xpub (Legacy P2SH)
            '86': { private: 0x0488ade4, public: 0x0488b21e }  // xpub (Taproot — no multi-sig BIP-48 variant)
        };
        const standardBip380 = { private: 0x0488ade4, public: 0x0488b21e };

        const isMulti = walletType === 'multi';
        const slip132Map = isMulti ? slip132Multi : slip132Single;
        // Specter/Nunchuk envelope also uses SLIP-132 encoding inside the
        // brackets (e.g. "[fp/48h/0h/0h/2h]Zpub..."). BIP-380 mode is the
        // only format that downshifts to the plain BIP-32 version bytes.
        const versionBytes = keyFormat === 'bip380' ? standardBip380 : slip132Map[pathType];

        // BIP-48 script-type suffix: 0'=Legacy, 1'=Nested, 2'=Native SegWit
        const bip48Suffix = { '44': "0'", '49': "1'", '84': "2'", '86': "2'" };

        // Derive — cross-reference Address Type × Wallet Type
        const seedBytes = await bip39.mnemonicToSeed(mnemonic, passphrase);
        const hdkey = HDKey.fromMasterSeed(seedBytes, versionBytes);
        const basePath = isMulti
            ? "m/48'/0'/0'/" + bip48Suffix[pathType]
            : 'm/' + pathType + "'/0'/0'";
        const accountNode = hdkey.derive(basePath);

        // Update fingerprint displays
        const derivedFP = hdkey.fingerprint.toString(16).padStart(8, '0').toLowerCase();
        const baseFP = _armOverrideMnemonic
            ? derivedFP  // Manual seed — show its own fingerprint
            : (session?.fingerprint || '--------');
        // exportFP: the fingerprint that MUST accompany the xpub in any
        // export file (Coldcard JSON, Electrum, Specter, BC-UR).  This is
        // always the passphrase-augmented fingerprint because the xpub is
        // derived from `mnemonicToSeed(mnemonic, passphrase)`.  Using the
        // base-seed FP when a passphrase is active creates a mismatch that
        // Nunchuk / Sparrow / Electrum will reject on import.
        const exportFP = derivedFP;
        const fpEl = document.getElementById('arm-fingerprint');
        const ppFpPanel = document.getElementById('arm-pp-fingerprint');

        // The top-level fingerprint is ALWAYS locked to the base seed identity
        if (fpEl) fpEl.textContent = baseFP;

        if (passphrase) {
            // Show dual panel: base + passphrase-derived fingerprints
            if (ppFpPanel) {
                ppFpPanel.style.display = 'block';
                document.getElementById('arm-base-fp').textContent = baseFP;
                document.getElementById('arm-pp-fp').textContent = derivedFP;
            }
        } else {
            // No passphrase — hide dual panel
            if (ppFpPanel) ppFpPanel.style.display = 'none';
        }

        // Display derivation path
        pathEl.textContent = basePath;

        // Display xpub (possibly wrapped in a JSON envelope or
        // re-encoded as a BC-UR crypto-hdkey for Nunchuk/Passport).
        // The legacy `specter` plain-text bracket descriptor option
        // was deprecated — its bare `[fp/path]xpub` was failing to
        // bind to a fingerprint inside Specter, breaking PSBT signing.
        // Selecting the unified Hardware Wallet JSON option produces
        // the canonical Coldcard Generic JSON, which Specter, Sparrow,
        // Nunchuk, and Coldcard all accept via SD-card / file import.
        const xpubValue = accountNode.publicExtendedKey;
        let displayValue = xpubValue;
        // Defensive normalization: any saved-state or external bridge
        // call still requesting the deprecated `specter` value falls
        // through to the canonical JSON path rather than rendering an
        // empty xpub.
        const effectiveKeyFormat = (keyFormat === 'specter') ? 'coldcard_json' : keyFormat;
        if (effectiveKeyFormat === 'coldcard_json') {
            // Canonical Coldcard "Generic JSON" wallet-export format.
            // Single-sig: parallel bip44 / bip49 / bip84 / bip86
            // sub-blocks each with name / deriv / xpub / _pub / xfp /
            // first. Multi-sig (BIP-48): single bip48_<N> section,
            // chain/account/master-xpub still at top level.
            //
            // Schema reference: Coldcard generic-wallet-export.md.
            // Implementation lives in _armBuildCanonicalColdcardJson
            // (single-sig) and the multi-sig branch of
            // arm_computeColdcardSnapshot — kept in sync so the live
            // preview matches the downloaded file byte-for-byte.
            try {
                if (isMulti) {
                    // Reuse the bip48Suffix map declared earlier in this
                    // function (the shared SLIP-132 derivation prelude).
                    var basePathMs  = "m/48'/0'/0'/" + bip48Suffix[pathType];
                    var slipMaster  = HDKey.fromMasterSeed(seedBytes, versionBytes);
                    // Fresh standard-bytes master so xfp is canonical
                    // master fingerprint regardless of the SLIP-132
                    // selection the user made above.
                    var stdMasterMs = HDKey.fromMasterSeed(seedBytes, { private: 0x0488ade4, public: 0x0488b21e });
                    var stdAccount  = stdMasterMs.derive(basePathMs);
                    var slipAccount = slipMaster.derive(basePathMs);
                    var sectionKeyMs = 'bip48_' + ({ '44': '0', '49': '1', '84': '2', '86': '2' }[pathType] || '2');
                    var sectionNameMs = ({ '84': 'p2wsh', '49': 'p2sh-p2wsh', '44': 'p2sh', '86': 'p2tr' })[pathType] || 'p2wsh';
                    var msObj = {
                        chain:   'BTC',
                        xfp:     stdMasterMs.fingerprint.toString(16).padStart(8, '0').toUpperCase(),
                        xpub:    stdMasterMs.publicExtendedKey,
                        account: 0
                    };
                    var sectionEntry = {
                        name:  sectionNameMs,
                        deriv: basePathMs,
                        xpub:  stdAccount.publicExtendedKey,
                        xfp:   stdAccount.fingerprint.toString(16).padStart(8, '0').toUpperCase()
                    };
                    if (pathType === '84' || pathType === '49') {
                        msObj[sectionKeyMs] = {
                            name:  sectionEntry.name,
                            deriv: sectionEntry.deriv,
                            xpub:  sectionEntry.xpub,
                            _pub:  slipAccount.publicExtendedKey,
                            xfp:   sectionEntry.xfp
                        };
                    } else {
                        msObj[sectionKeyMs] = sectionEntry;
                    }
                    displayValue = JSON.stringify(msObj, null, 2);
                } else {
                    // Single-sig: helper emits ONLY the bipNN block
                    // matching the active Address Type dropdown
                    // (pathType: '84' → bip84, '49' → bip49, etc.).
                    // Top-level chain/xfp/master-xpub/account are
                    // always present.
                    var canonical = _armBuildCanonicalColdcardJson(seedBytes, btcSigner, HDKey, 0, pathType);
                    displayValue = JSON.stringify(canonical, null, 2);
                }
            } catch (jsonErr) {
                displayValue = 'Coldcard JSON build failed: ' + jsonErr.message;
            }
        } else if (effectiveKeyFormat === 'descriptor_text') {
            // The same text Output Descriptor makes, from the same code:
            // single-sig is the full wallet descriptor with its checksum;
            // multi-sig is this seed's cosigner key, which the
            // coordinator puts into the multi-sig descriptor.
            displayValue = isMulti
                ? (await _descLocalKeyOrigin(mnemonic, passphrase, pathType)).origin
                : _descSingleSig(seedBytes, pathType).descriptor;
        } else if (effectiveKeyFormat === 'key_origin') {
            // [fingerprint/path]xpub on its own: the key expression of a
            // descriptor, as Specter-DIY shows it. Specter Desktop's Add
            // device → Scan QR code reads this text directly; a short,
            // easy-to-scan QR code. Hardened steps written with h.
            var _ko = isMulti
                ? (await _descLocalKeyOrigin(mnemonic, passphrase, pathType)).origin
                : ((_descSingleSig(seedBytes, pathType).descriptor.match(/\[[0-9a-fA-F]{8}\/[^\]]*\][a-zA-Z]pub[1-9A-HJ-NP-Za-km-z]+/) || [''])[0]);
            displayValue = _ko.replace(/'/g, 'h');
        } else if (effectiveKeyFormat === 'nunchuk_json') {
            // Nunchuk-specific minimal schema. Strictly:
            //   { xfp, bipNN_or_bip48_N: { deriv, xpub, path, name } }
            // No chain/account, no parallel bipNN blocks, no _pub field.
            // Implementation lives in _armBuildNunchukJson; the live
            // preview reuses the same builder as the downloader so the
            // on-screen JSON is byte-for-byte identical to the .json
            // file the user will save.
            try {
                var nunchukObj = _armBuildNunchukJson(seedBytes, HDKey, pathType, isMulti);
                displayValue = JSON.stringify(nunchukObj, null, 2);
            } catch (nunchukErr) {
                displayValue = 'Nunchuk JSON build failed: ' + nunchukErr.message;
            }
        } else if (effectiveKeyFormat === 'electrum_json') {
            // Electrum Watch-Only JSON — `bip32` keystore (NOT `hardware`).
            // Investigated and confirmed against Electrum 4.x source: this
            // schema lets `File > Open` import a watch-only single-sig
            // wallet that preserves the master fingerprint in PSBTs WITHOUT
            // triggering the hardware-plugin loader. Switching `type` to
            // "hardware" + "hw_type": "coldcard" was the previous behavior
            // and caused USB plugin instantiation on desktop Electrum
            // builds with no Coldcard attached.
            //
            //   {
            //     "seed_version": 53,
            //     "use_encryption": false,
            //     "wallet_type": "standard",
            //     "keystore": {
            //       "type": "bip32",
            //       "xpub": "<SLIP-132 key — version byte selects script type>",
            //       "xprv": null,                     // null ⇒ watch-only
            //       "derivation": "m/<NN>'/0'/0'",    // depth-3 path
            //       "root_fingerprint": "<8-hex-LC>", // master XFP, BE hex
            //       "label": "SafeKeep Watch-Only <FP>"
            //     }
            //   }
            //
            // root_fingerprint MUST be supplied as 8 lowercase hex chars.
            // Electrum cannot recover it from the xpub alone at depth ≥ 2,
            // so this is the only field that bridges the master XFP into
            // every PSBT Electrum subsequently builds. Preview value is
            // the same structure the downloader produces (see
            // arm_computeElectrumSnapshot) so WYSIWYG.
            // Both single-sig AND multi-sig wallets emit the same
            // single-cosigner BIP-32 keystore shape. The previous
            // version of this branch refused multi-sig with a warning
            // string, but Specter's import flow specifically wants
            // ONE such file PER COSIGNER — wallet_type stays "standard"
            // even for the multi-sig case because the JSON describes a
            // single key, not the wallet quorum.  The upstream xpub /
            // path / fingerprint logic in this same function already
            // computed the multi-sig values correctly when isMulti is
            // true (basePath = m/48'/0'/0'/<bip48Suffix>, xpubValue =
            // SLIP-132 multi-sig key matching that path), so the JSON
            // body below is byte-identical between single and multi
            // except for those derivation-driven fields.
            var electrumObj = {
                seed_version: 53,
                use_encryption: false,
                wallet_type: 'standard',
                keystore: {
                    type: 'bip32',
                    xpub: xpubValue,
                    xprv: null,
                    derivation: basePath,
                    root_fingerprint: exportFP.toLowerCase(),
                    label: 'SafeKeep Watch-Only ' + exportFP.toUpperCase()
                }
            };
            displayValue = JSON.stringify(electrumObj, null, 2);
        } else if (effectiveKeyFormat === 'electrum_coldcard_json') {
            // Electrum Compatible JSON — Coldcard-mimic keystore (task #197).
            //
            //   {
            //     "seed_version": 17,
            //     "use_encryption": false,
            //     "wallet_type": "standard",
            //     "keystore": {
            //       "type":       "hardware",
            //       "hw_type":    "coldcard",
            //       "label":      "SafeKeepVault Import <FP-UPPERCASE>",
            //       "ckcc_xfp":   <little-endian uint32 of fingerprint>,
            //       "ckcc_xpub":  "<root xpub at m/, standard BIP-32>",
            //       "derivation": "m/<NN>h/0h/0h",
            //       "xpub":       "<derived xpub at active path, SLIP-132 preserved>"
            //     }
            //   }
            //
            // The display preview MUST be byte-identical to what
            // arm_computeElectrumColdcardSnapshot() emits at download time
            // — same JSON object, same field order, same little-endian
            // ckcc_xfp conversion. Single-sig only (Electrum multisig
            // takes a per-cosigner wizard path).
            if (isMulti) {
                displayValue = 'Electrum Compatible JSON is single-sig only.\nElectrum multisig uses a per-cosigner import flow — switch to the Hardware Wallet JSON format.';
            } else {
                try {
                    // Standard-BIP-32 root for the m/ ckcc_xpub (always xpub,
                    // never zpub/ypub regardless of script type — Coldcard's
                    // master root serialization is script-type-agnostic).
                    var ecc_stdRoot = HDKey.fromMasterSeed(seedBytes, { private: 0x0488ade4, public: 0x0488b21e });
                    // Big-endian fingerprint as uint32, then convert to LE
                    // via DataView for byte-perfect correctness regardless
                    // of JS signed-bit-shift quirks.
                    var ecc_fpBE = ecc_stdRoot.fingerprint >>> 0;
                    var ecc_buf  = new ArrayBuffer(4);
                    var ecc_view = new DataView(ecc_buf);
                    ecc_view.setUint32(0, ecc_fpBE, /*littleEndian=*/false);
                    var ecc_ckccXfp = ecc_view.getUint32(0, /*littleEndian=*/true);
                    // Coldcard / Electrum prefer 'h' over apostrophes for
                    // hardened indices in the derivation string.
                    var ecc_derivH  = basePath.replace(/'/g, 'h');
                    var ecc_fpHexUp = exportFP.toUpperCase();
                    var electrumColdcardObj = {
                        seed_version:   17,
                        use_encryption: false,
                        wallet_type:    'standard',
                        keystore: {
                            type:       'hardware',
                            hw_type:    'coldcard',
                            label:      'SafeKeepVault Import ' + ecc_fpHexUp,
                            ckcc_xfp:   ecc_ckccXfp,
                            ckcc_xpub:  ecc_stdRoot.publicExtendedKey,
                            derivation: ecc_derivH,
                            xpub:       xpubValue   // accountNode.publicExtendedKey, SLIP-132 preserved
                        }
                    };
                    displayValue = JSON.stringify(electrumColdcardObj, null, 2);
                } catch (eccErr) {
                    displayValue = 'Electrum Compatible JSON build failed: ' + eccErr.message;
                }
            }
        } else if (effectiveKeyFormat === 'bcur') {
            // Nunchuk / Passport BC-UR: ur:crypto-account/<bytewords>
            //   BCR-2020-015 crypto-account (#6.311):
            //     1 master-fingerprint (uint32, base-seed identity)
            //     2 output-descriptors — array of crypto-output entries
            //   Each crypto-output is a script-expression-tagged
            //   crypto-hdkey (#6.303). The script expression is
            //   selected by the Wallet Type × Address Type grid:
            //       single-sig 84 → wpkh (404)
            //       single-sig 49 → sh(wpkh) (400→404)
            //       single-sig 86 → tr (409)
            //       single-sig 44 → pkh (403)
            //       multi-sig  84 → wsh (401)
            //       multi-sig  49 → sh(wsh) (400→401)
            //       multi-sig  44 → sh (400)
            //   The hdkey itself is identical to the bare-hdkey
            //   encoding (pubkey/chain-code/origin/parent-fp),
            //   just tagged 303 because it's embedded.
            //   Uppercase is applied at the very end so the QR
            //   library picks Alphanumeric mode (smaller QR).
            try {
                var urLower = ARM_URH.encodeAccountAsCryptoAccountUR(
                    accountNode,
                    exportFP,
                    basePath,
                    pathType,
                    isMulti
                );
                displayValue = urLower.toUpperCase();
            } catch (urErr) {
                displayValue = 'BC-UR encoding failed: ' + urErr.message;
            }
        }
        xpubEl.textContent = displayValue;

        // Format-specific UI chrome — buttons are NOT mode-toggled here
        // any more. Copy / Show QR / Download JSON are universally
        // visible (rendered statically in the markup); their behavior
        // is context-aware at click time. The only thing this block now
        // controls is how the <pre> preview block itself paints:
        //   • JSON formats        → multi-line pre-wrap + monospace
        //   • Text formats        → inline default (slip132 plain xpub,
        //                           bip32 standard xpub, BIP-380
        //                           bracketed descriptor, BC-UR ASCII)
        var qrBtn       = document.getElementById('arm-xpub-qr-btn');
        var qrWrap      = document.getElementById('arm-xpub-qr');
        var isJsonFmt   = (effectiveKeyFormat === 'coldcard_json'
                           || effectiveKeyFormat === 'nunchuk_json'
                           || effectiveKeyFormat === 'electrum_json'
                           || effectiveKeyFormat === 'electrum_coldcard_json');
        if (isJsonFmt) {
            xpubEl.style.whiteSpace = 'pre-wrap';
            xpubEl.style.fontFamily = 'monospace';
        } else {
            xpubEl.style.whiteSpace = '';
            xpubEl.style.fontFamily = '';
        }
        // Format change invalidates any open QR — the encoded payload
        // would still reflect the previous format's preview text. Force-
        // dismiss so the user re-opens it for the new payload.
        if (qrWrap && qrWrap.style.display !== 'none') {
            qrWrap.style.display = 'none';
            _armXpubQRVisible = false;
            if (qrBtn) qrBtn.textContent = 'Show QR';
            skqr_stop(document.getElementById('arm-xpub-qr-canvas'));
        }

        // If interactive QR is showing, update it too. Encodes whichever
        // string is in the xpub display — plain key or Specter envelope.
        if (_armXpubQRVisible) {
            const canvas = document.getElementById('arm-xpub-qr-canvas');
            if (canvas && window.QRCode) {
                try {
                    await QRCode.toCanvas(canvas, displayValue, {
                        width: 280, margin: 2,
                        color: { dark: '#000000', light: '#ffffff' }
                    });
                } catch (_) {}
            }
        }

        // Passphrase prints via the existing input card at the top of the
        // Armory layout.  The old arm-print-passphrase div duplicated it
        // both on screen and in the PDF — removed.

        // Generate first 5 receive addresses
        if (isMulti) {
            // Multi-sig: addresses require all cosigner keys — show notice
            const row = document.createElement('tr');
            row.innerHTML = '<td colspan="2" style="color: var(--skb-text-muted); font-size: 0.8125rem; padding: 0.75rem 0;">Multi-sig addresses need every co-signer\u2019s xpub. Use the Output Descriptor tool to build the wallet and see its addresses.</td>';
            addrBody.appendChild(row);
        } else {
            for (let i = 0; i < 5; i++) {
                const childNode = hdkey.derive(basePath + '/0/' + i);
                let address = '';
                if (pathType === '84') {
                    address = btcSigner.p2wpkh(childNode.publicKey).address;
                } else if (pathType === '86') {
                    address = btcSigner.p2tr(childNode.publicKey.slice(1, 33)).address;
                } else if (pathType === '49') {
                    address = btcSigner.p2sh(btcSigner.p2wpkh(childNode.publicKey)).address;
                } else if (pathType === '44') {
                    address = btcSigner.p2pkh(childNode.publicKey).address;
                }
                const row = document.createElement('tr');
                row.innerHTML = '<td>' + i + '</td><td>' + address + '</td>';
                addrBody.appendChild(row);
            }
        }

    } catch (err) {
        xpubEl.textContent = 'Derivation Error: ' + err.message;
        xpubEl.style.color = 'var(--skb-danger)';
    }
}

// Copy the live <pre> block contents to the clipboard.
//
// "xpub" is a historical name — this button copies WHATEVER the user is
// currently looking at:
//   • slip132 / bip380              → plain xpub string
//   • descriptor_text (BIP-380)     → "[fp/deriv-h]xpub" bracket descriptor
//   • coldcard_json / nunchuk_json / electrum_json → JSON wallet payload
// The success toast labels the payload generically so it isn't a lie when
// the buffer holds a JSON blob or a descriptor.
function arm_copyXpub() {
    const text = document.getElementById('arm-xpub').textContent;
    if (!text
        || text.startsWith('Calculating')
        || text.startsWith('Confirm the passphrase')
        || text.startsWith('Derivation')
        || text.startsWith('Coldcard JSON build failed')
        || text.startsWith('Nunchuk JSON build failed')
        || text.startsWith('Electrum JSON build failed')
        || text.startsWith('BC-UR encoding failed')) return;
    navigator.clipboard.writeText(text).then(() => {
        showStatus('Copied to clipboard.', 'success');
    });
}

