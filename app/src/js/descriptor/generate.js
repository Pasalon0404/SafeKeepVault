// =============================================
// GENERATE DESCRIPTOR — Unified (single + multi)
// =============================================
async function desc_generate() {
    try {
        var bip39 = window.BtcMath?.bip39;
        var wordlist = window.BtcMath?.wordlist;
        var HDKey = window.BtcMath?.HDKey;
        var btcSigner = window.BtcMath?.btcSigner;

        if (!bip39 || !HDKey) {
            throw new Error('Core crypto libraries (bip39/HDKey) not loaded. Is shared/boot.js present?');
        }

        var ppId = desc_state.mode === 'single' ? 'desc-passphrase' : 'desc-ms-passphrase';
        if (!_descPassphraseConfirmed(ppId)) {
            desc_onPassphraseInput(ppId);
            var confirmEl = document.getElementById(ppId + '-confirm');
            if (confirmEl) confirmEl.focus();
            throw new Error('Type the passphrase again in the box under it first. A typo would give you the descriptor of a different, empty wallet.');
        }

        var custodyBox = document.getElementById('desc-ms-custody');
        if (custodyBox) { custodyBox.hidden = true; custodyBox.innerHTML = ''; }
        if (desc_state.mode === 'single') {
            // ===== SINGLE-SIG PATH =====
            await desc_generateSingle(bip39, wordlist, HDKey, btcSigner);
        } else {
            // ===== MULTI-SIG PATH =====
            await desc_generateMulti(bip39, wordlist, HDKey, btcSigner);
        }
    } catch (e) {
        showStatus('Descriptor failed: ' + e.message, 'error');
        document.getElementById('desc-output').style.display = 'none';
    }
}

// =============================================
// SINGLE-SIG GENERATION (unchanged from before)
// =============================================
/* The single-sig descriptor for one seed (with its passphrase already
   applied) and script type 84/86/49/44. Seed Management's "Output
   Descriptor (BIP-380)" key format uses it too, so both tools agree. */
function _descSingleSig(seedBytes, scriptType) {
    var HDKey = window.BtcMath.HDKey;
    var derivationPath = "m/" + scriptType + "'/0'/0'";
    var rootNode = HDKey.fromMasterSeed(seedBytes, { public: 0x0488b21e, private: 0x0488ade4 });
    var fingerprint = rootNode.fingerprint.toString(16).padStart(8, '0');

    var accountNode = rootNode.derive(derivationPath);
    // BIP-380: descriptors require standard xpub prefix regardless of
    // script type (the wpkh/wsh/sh/tr wrapper carries the script-type
    // information). The accountNode already serializes as xpub by
    // default because rootNode was created with the standard
    // { public: 0x0488b21e, private: 0x0488ade4 } version pair, which
    // it inherits during .derive(). DO NOT mutate accountNode.versions
    // here — replacing it with a single-property { public: ... } object
    // strips the matching `private` field that the library's internal
    // child-derivation pipeline expects, which broke the verification-
    // address derivation loop in multisig builds (regression hunt of
    // task #188). Output is normalized via _descNormalizeXpub instead
    // — a no-op for the locally-derived key, but kept as defense in
    // depth in case a future HDKey upgrade changes the default
    // serialization.
    var extPubKey = _descNormalizeXpub(accountNode.publicExtendedKey);

    var cleanPath = derivationPath.replace('m/', '');
    var keyOrigin = '[' + fingerprint + '/' + cleanPath + ']' + extPubKey;

    var descriptorBody = '';
    var keyStr = keyOrigin + '/<0;1>/*';
    if (scriptType === '84')      descriptorBody = 'wpkh(' + keyStr + ')';
    else if (scriptType === '86') descriptorBody = 'tr(' + keyStr + ')';
    else if (scriptType === '49') descriptorBody = 'sh(wpkh(' + keyStr + '))';
    else if (scriptType === '44') descriptorBody = 'pkh(' + keyStr + ')';
    else throw new Error('Unknown script type: ' + scriptType);

    var checksum = desc_checksum(descriptorBody);
    if (!checksum) throw new Error('BIP-380 checksum computation failed.');
    return { descriptor: descriptorBody + '#' + checksum, fingerprint: fingerprint, accountNode: accountNode };
}

async function desc_generateSingle(bip39, wordlist, HDKey, btcSigner) {
    var seq = ++_descBuildSeq;
    if (!desc_state.loadedSeed) {
        throw new Error('No seed loaded. Load a seed from session or enter one manually.');
    }
    if (!bip39.validateMnemonic(desc_state.loadedSeed, wordlist)) {
        throw new Error('Invalid seed phrase (bad checksum).');
    }

    var scriptType = desc_state.scriptType;
    // Do NOT trim: a BIP-39 passphrase is exact — a leading/trailing space is
    // part of it and yields a different wallet. Every other tool (dashboard,
    // Seed Management, BIP-85, PSBT Signer) uses the raw value, so trimming
    // here showed a DIFFERENT wallet's descriptor than the one being signed.
    var passphrase = document.getElementById('desc-passphrase').value || '';

    // ---- Silent Payment (BIP-352 / BIP-392) ----
    // A wholly different output type: a single static sp1q address + a BIP-392
    // sp() watch-only descriptor, not an HD chain of sequential addresses.
    if (scriptType === '352') {
        var SP = window.SilentPayments;
        if (!SP) throw new Error('Silent Payments module not loaded.');
        var spSeedBytes = await bip39.mnemonicToSeed(desc_state.loadedSeed, passphrase);
        if (seq !== _descBuildSeq) return;   // edited meanwhile: this belongs to what was entered before
        var spRoot = HDKey.fromMasterSeed(spSeedBytes, { public: 0x0488b21e, private: 0x0488ade4 });
        var spFp = spRoot.fingerprint.toString(16).padStart(8, '0');
        var scanNode = spRoot.derive("m/352'/0'/0'/1'/0");   // scan key (private)
        var spendNode = spRoot.derive("m/352'/0'/0'/0'/0");  // spend key (public)
        if (!scanNode.privateKey) throw new Error('Could not derive the Silent Payment scan key.');
        var spAddress = SP.encodeSilentPaymentAddress(scanNode.publicKey, spendNode.publicKey);
        var spscan = SP.encodeSpscan(scanNode.privateKey, spendNode.publicKey);
        var spBody = 'sp([' + spFp + '/352h/0h/0h]' + spscan + ')';
        var spChecksum = desc_checksum(spBody);
        if (!spChecksum) throw new Error('BIP-380 checksum computation failed.');
        var spDescriptor = spBody + '#' + spChecksum;
        desc_state.currentDescriptor = spDescriptor;
        desc_state.imported = null;
        document.getElementById('desc-descriptor-text').textContent = spDescriptor;
        if (typeof _descRenderComposition === 'function') { try { _descRenderComposition(spDescriptor); } catch (e) { /* the makeup is extra: never block the card */ } }
        // Address verification override: ONE static sp1q address (no m/0/i
        // chain, so there's no path/index label — the row is just the bare
        // address. Earlier versions prefixed an "sp1q" path-style marker that
        // visually duplicated the address's own bech32m prefix ("sp1q sp1q…")
        // and leaked into Wallet Record's first-address pull. Render the
        // address only.
        document.getElementById('desc-address-list').innerHTML =
            '<div style="margin-bottom: 0.3rem; word-break: break-all;">' + spAddress + '</div>';
        _descShowAddrExport(false);
        desc_recvReset();
        document.getElementById('desc-output').style.display = 'block';
        document.getElementById('desc-qr-wrap').style.display = 'none';
        document.getElementById('desc-qr-toggle-btn').textContent = 'Show QR';
        showStatus('Silent Payment descriptor generated. Fingerprint: ' + spFp.toUpperCase(), 'success');
        return;
    }

    var seedBytes = await bip39.mnemonicToSeed(desc_state.loadedSeed, passphrase);
    if (seq !== _descBuildSeq) return;   // edited meanwhile: this belongs to what was entered before
    var single = _descSingleSig(seedBytes, scriptType);
    var fingerprint = single.fingerprint;
    var accountNode = single.accountNode;
    var finalDescriptor = single.descriptor;
    desc_state.currentDescriptor = finalDescriptor;
    desc_state.imported = null;

    document.getElementById('desc-descriptor-text').textContent = finalDescriptor;
    if (typeof _descRenderComposition === 'function') { try { _descRenderComposition(finalDescriptor); } catch (e) { /* the makeup is extra: never block the card */ } }

    // Address verification
    var addrHtml = '';
    if (btcSigner) {
        for (var i = 0; i < 5; i++) {
            try {
                var childNode = accountNode.deriveChild(0).deriveChild(i);
                var pubkey = childNode.publicKey;
                var address = '';
                if (scriptType === '84')      address = btcSigner.p2wpkh(pubkey).address;
                else if (scriptType === '86') { var xOnly = pubkey.slice(1, 33); address = btcSigner.p2tr(xOnly).address; }
                else if (scriptType === '49') { var inner = btcSigner.p2wpkh(pubkey); address = btcSigner.p2sh(inner).address; }
                else if (scriptType === '44') address = btcSigner.p2pkh(pubkey).address;
                addrHtml += '<div style="margin-bottom: 0.3rem;"><span style="color: var(--skb-text-muted);">m/0/' + i + '</span> &nbsp; ' + address + '</div>';
            } catch (ae) {
                addrHtml += '<div style="margin-bottom: 0.3rem; color: var(--skb-danger);">m/0/' + i + ' — error</div>';
            }
        }
    } else {
        addrHtml = '<div style="color: var(--skb-text-muted); font-size: 0.8125rem;">Address preview requires btcSigner library.</div>';
    }
    document.getElementById('desc-address-list').innerHTML = addrHtml;
    _descShowAddrExport(true);
    desc_recvReset();

    document.getElementById('desc-output').style.display = 'block';
    document.getElementById('desc-qr-wrap').style.display = 'none';
    document.getElementById('desc-qr-toggle-btn').textContent = 'Show QR';
    showStatus('Descriptor generated. Fingerprint: ' + fingerprint.toUpperCase(), 'success');
}

// =============================================
// MULTI-SIG GENERATION (BIP-48 sortedmulti)
// Supports: Native SegWit (P2WSH), Nested (P2SH-P2WSH), Legacy (P2SH)
// =============================================
async function desc_generateMulti(bip39, wordlist, HDKey, btcSigner) {
    var seq = ++_descBuildSeq;
    var m = desc_state.msM;
    var n = desc_state.msN;
    var addrType = desc_state.msAddrType || '84';

    // BIP-48 script-type suffix: 0'=Legacy P2SH, 1'=Nested P2SH-P2WSH, 2'=Native P2WSH
    var bip48SuffixMap = { '44': "0'", '49': "1'", '84': "2'" };
    var bip48Suffix = bip48SuffixMap[addrType] || "2'";
    var derivationPath = "m/48'/0'/0'/" + bip48Suffix;
    var cleanPath = derivationPath.replace('m/', '');

    // === Key 1: This device (from session seed) ===
    var sessionSeed = window.SeedSession?.get()?.mnemonic;
    if (!sessionSeed) {
        throw new Error('No master seed in session. Generate or restore a seed first for Key 1 (This Device).');
    }
    if (!bip39.validateMnemonic(sessionSeed, wordlist)) {
        throw new Error('Session seed is invalid (bad checksum).');
    }

    var passphrase = document.getElementById('desc-ms-passphrase')?.value || ''; // exact — never trim a BIP-39 passphrase
    var seedBytes = await bip39.mnemonicToSeed(sessionSeed, passphrase);
    if (seq !== _descBuildSeq) return;   // edited meanwhile: this belongs to what was entered before
    var rootNode = HDKey.fromMasterSeed(seedBytes, { public: 0x0488b21e, private: 0x0488ade4 });
    var fingerprint = rootNode.fingerprint.toString(16).padStart(8, '0');

    var accountNode = rootNode.derive(derivationPath);
    // BIP-380: descriptors require standard xpub prefix regardless of
    // multisig flavor. The wsh / sh(wsh(...)) / sh(...) wrapper around
    // sortedmulti carries the script-type information; embedding a
    // Zpub or Ypub here would break parsing in Bitcoin Core, Sparrow,
    // and Nunchuk.
    //
    // DO NOT mutate accountNode.versions here. The accountNode
    // inherits { public: 0x0488b21e, private: 0x0488ade4 } from
    // rootNode during .derive(), which already produces an xpub
    // when serialized. Overwriting with { public: ... } strips the
    // matching `private` field and the @scure/bip32 child-derivation
    // pipeline relies on that pair during the address-verification
    // loop — replacing it broke address derivation for any multisig
    // descriptor (regression #188). Normalize the OUTPUT string
    // instead, which is a no-op for already-xpub keys but defends
    // against future HDKey upgrades.
    var localXpub = _descNormalizeXpub(accountNode.publicExtendedKey);

    var keyOrigins = [];
    var accountNodes = [];

    // Key 1 origin string
    keyOrigins.push('[' + fingerprint + '/' + cleanPath + ']' + localXpub);
    accountNodes.push(accountNode);

    // === Keys 2 through N: Co-signer xpubs ===
    for (var i = 2; i <= n; i++) {
        var xpubInput = document.getElementById('desc-ms-xpub-' + i);
        var rawVal = xpubInput ? xpubInput.value.trim() : '';
        if (!rawVal) throw new Error('Co-signer Key ' + i + ' is empty. Enter or scan an xpub.');

        // Read optional fingerprint from dedicated input
        var fpInput = document.getElementById('desc-ms-fp-' + i);
        var userFP = fpInput ? fpInput.value.trim().toLowerCase().replace(/[^0-9a-f]/g, '') : '';

        // Some wallets add the address path after the key (…/<0;1>/* or …/0/*).
        // The descriptor adds /<0;1>/* itself, so drop it here; anything else
        // after the xpub can't be used.
        rawVal = rawVal.replace(/\/(?:<0;1>|0)\/\*$/, '');
        if (/^(\[[^\]]*\])?[A-Za-z0-9]+[/]/.test(rawVal)) {
            throw new Error('Co-signer Key ' + i + ' has a path after the xpub that can\u2019t be used. Enter just [fingerprint/path]xpub.');
        }

        // Parse the key origin format: [fp/path]xpub...
        // If the user just pasted a bare xpub, wrap it with fingerprint (user-provided or placeholder)
        var keyOriginStr = '';
        if (rawVal.startsWith('[')) {
            // The key names its own fingerprint. The box only fills in for the
            // 00000000 placeholder: with two different ones, one is wrong, and
            // the hardware wallet would refuse to sign for the wrong one.
            var keyFP = _descKeyFp(rawVal);
            if (keyFP && userFP && userFP !== keyFP) {
                throw new Error('Co-signer Key ' + i + ' says its fingerprint is ' + keyFP.toUpperCase() + ', but the Master Fingerprint box says ' + userFP.toUpperCase() + '. Clear the box to use the key\u2019s own, or enter the right key.');
            }
            if (userFP && userFP.length === 8) {
                // Replace the fingerprint inside the brackets
                keyOriginStr = rawVal.replace(/^\[([0-9a-fA-F]{8})/, '[' + userFP);
            } else {
                keyOriginStr = rawVal;
            }
        } else {
            // Bare xpub — wrap with user fingerprint or placeholder
            var cosignerFP = (userFP && userFP.length === 8) ? userFP : '00000000';
            keyOriginStr = '[' + cosignerFP + '/' + cleanPath + ']' + rawVal;
        }

        // BIP-380 normalization: split out the xpub portion of the
        // key-origin string and pass it through _descNormalizeXpub so
        // a Zpub / Ypub / vpub / etc. pasted from a hardware wallet or
        // an external coordinator gets converted to the standard xpub
        // (or tpub on testnet) prefix before it lands in the descriptor.
        // No-op for keys that are already in standard form.
        var bracketEnd = keyOriginStr.indexOf(']');
        if (bracketEnd > 0) {
            var prefix = keyOriginStr.slice(0, bracketEnd + 1);
            var xpubPart = keyOriginStr.slice(bracketEnd + 1);
            keyOriginStr = prefix + _descNormalizeXpub(xpubPart);
        }

        // A key from a different BIP-48 script type (e.g. read at …/2' for
        // Native SegWit) would make a wallet other wallets can't match.
        var originMatch = /^\[[0-9a-fA-F]{8}\/48['h]\/0['h]\/0['h]\/([0-2])['h]\]/.exec(keyOriginStr);
        if (originMatch && originMatch[1] + "'" !== bip48Suffix) {
            var typeNames = { "0'": 'Legacy (P2SH)', "1'": 'Nested SegWit (P2SH-P2WSH)', "2'": 'Native SegWit (P2WSH)' };
            throw new Error('Co-signer Key ' + i + ' is a ' + typeNames[originMatch[1] + "'"] + ' key (m/48\'/0\'/0\'/' + originMatch[1] +
                '\'), but the address type is ' + typeNames[bip48Suffix] + '. Re-import the key for this address type, or change the address type.');
        }

        keyOrigins.push(keyOriginStr);

        // Try to decode the xpub for address generation
        try {
            // Extract the xpub part (after the ] bracket)
            var xpubPart = keyOriginStr.includes(']') ? keyOriginStr.split(']')[1] : rawVal;
            var cosignerNode = HDKey.fromExtendedKey(xpubPart);
            accountNodes.push(cosignerNode);
        } catch (decErr) {
            throw new Error('Co-signer Key ' + i + ': invalid xpub — ' + decErr.message);
        }
    }

    // === Every key must be different ===
    // The same key twice (the same QR scanned for two cosigners, or a
    // cosigner that is this device's own key) makes a multisig whose
    // addresses can't be built, and wallets read it as fewer keys.
    for (var da = 0; da < accountNodes.length; da++) {
        for (var db = da + 1; db < accountNodes.length; db++) {
            if (desc_arraysEqual(accountNodes[da].publicKey, accountNodes[db].publicKey)) {
                throw new Error(da === 0
                    ? 'Key ' + (db + 1) + ' is the same key as Key 1 (this device). Scan Key ' + (db + 1) + '\u2019s xpub from the other cosigner\u2019s wallet.'
                    : 'Key ' + (da + 1) + ' and Key ' + (db + 1) + ' are the same key. Each cosigner needs its own seed \u2014 scan Key ' + (db + 1) + ' again from the right wallet.');
            }
        }
    }

    // === Build the multisig descriptor ===
    // Wrap based on address type:
    //   Native SegWit (84): wsh(sortedmulti(M, ...))
    //   Nested SegWit (49): sh(wsh(sortedmulti(M, ...)))
    //   Legacy (44):        sh(sortedmulti(M, ...))
    var keysStr = keyOrigins.map(function(k) { return k + '/<0;1>/*'; }).join(',');
    var sortedMultiBody = 'sortedmulti(' + m + ',' + keysStr + ')';
    var descriptorBody;
    if (addrType === '84') {
        descriptorBody = 'wsh(' + sortedMultiBody + ')';
    } else if (addrType === '49') {
        descriptorBody = 'sh(wsh(' + sortedMultiBody + '))';
    } else {
        // Legacy P2SH (44)
        descriptorBody = 'sh(' + sortedMultiBody + ')';
    }

    var checksum = desc_checksum(descriptorBody);
    if (!checksum) throw new Error('BIP-380 checksum failed — descriptor may contain invalid characters.');
    var finalDescriptor = descriptorBody + '#' + checksum;
    desc_state.currentDescriptor = finalDescriptor;
    desc_state.imported = null;

    document.getElementById('desc-descriptor-text').textContent = finalDescriptor;
    if (typeof _descRenderComposition === 'function') { try { _descRenderComposition(finalDescriptor); } catch (e) { /* the makeup is extra: never block the card */ } }

    // === Address verification ===
    var addrHtml = '';
    if (btcSigner && accountNodes.length === n) {
        for (var ai = 0; ai < 5; ai++) {
            try {
                var childPubkeys = [];
                for (var ki = 0; ki < accountNodes.length; ki++) {
                    var childKey = accountNodes[ki].deriveChild(0).deriveChild(ai);
                    childPubkeys.push(childKey.publicKey);
                }
                // sortedmulti: sort pubkeys lexicographically
                childPubkeys.sort(function(a, b) {
                    for (var k = 0; k < Math.min(a.length, b.length); k++) {
                        if (a[k] !== b[k]) return a[k] - b[k];
                    }
                    return a.length - b.length;
                });

                var ms = btcSigner.p2ms(m, childPubkeys);
                var addr;
                if (addrType === '84') {
                    addr = btcSigner.p2wsh(ms).address;
                } else if (addrType === '49') {
                    addr = btcSigner.p2sh(btcSigner.p2wsh(ms)).address;
                } else {
                    // Legacy P2SH
                    addr = btcSigner.p2sh(ms).address;
                }
                addrHtml += '<div style="margin-bottom: 0.3rem;"><span style="color: var(--skb-text-muted);">m/0/' + ai + '</span> &nbsp; ' + addr + '</div>';
            } catch (ae) {
                // Don't report a descriptor whose addresses can't be built as a success.
                throw new Error('Address ' + ai + ' couldn\u2019t be worked out from these keys (' + ae.message + '). Check each co-signer\u2019s xpub.');
            }
        }
    } else {
        addrHtml = '<div style="color: var(--skb-text-muted); font-size: 0.8125rem;">Address preview requires btcSigner library and all co-signer keys.</div>';
    }
    document.getElementById('desc-address-list').innerHTML = addrHtml;
    _descShowAddrExport(true);
    desc_recvReset();

    document.getElementById('desc-output').style.display = 'block';
    document.getElementById('desc-qr-wrap').style.display = 'none';
    document.getElementById('desc-qr-toggle-btn').textContent = 'Show QR';

    await _descMsCustody(keyOrigins, m);

    var addrTypeLabels = { '84': 'P2WSH', '49': 'P2SH-P2WSH', '44': 'P2SH' };
    showStatus(m + '-of-' + n + ' ' + (addrTypeLabels[addrType] || 'P2WSH') + ' multisig descriptor generated. Local fingerprint: ' + fingerprint.toUpperCase(), 'success');
}

