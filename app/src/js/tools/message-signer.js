// ======================================================================
//  THE WITNESS — BIP-322 Message Signing
// ======================================================================
// BIP-322 "simple" signature for P2WPKH and P2TR addresses.
//
// Protocol summary:
//   1. Build a virtual "to_spend" tx: OP_0 OP_RETURN <tag("BIP0322-signed-message")> <SHA256(message)>
//   2. Build a "to_sign" tx spending the to_spend output via the address's scriptPubKey
//   3. Sign the to_sign tx with the derived private key
//   4. Serialize the witness stack as the signature (base64-encoded)
//
// For P2WPKH: standard ECDSA witness [sig, pubkey]
// For P2TR:   Schnorr keyspend witness [schnorr_sig]
// ======================================================================

var _authDerivedKey = null;
var _authDerivedAddress = '';
var _authLastSignature = '';
var _authSignSeq = 0, _authVerifySeq = 0;   // bumped by each run and each edit, so a late result is dropped

var AUTH_PATH_PRESETS = {
    '84': "m/84'/0'/0'/0/0",
    '86': "m/86'/0'/0'/0/0",
    '49': "m/49'/0'/0'/0/0",
    '44': "m/44'/0'/0'/0/0"
};

// ── Tool-state persistence ──────────────────────────────────────────────
// Per-session cache so the user doesn't lose work when navigating away to
// another tool (e.g. the Courier) and back. Stored in sessionStorage so it
// dies with the tab/kiosk session and is also explicitly wiped whenever the
// master seed is cleared (see _wipeAllVolatileSeedState + vaultLock). Note:
// everything cached here — message text, derivation path, derived address,
// BIP-322 signature — is non-secret attestation data meant to be shared; the
// private key is never persisted.
var AUTH_STATE_KEY = 'skb_msg_state';

/** Snapshot the Sign-section inputs/outputs into sessionStorage. */
function auth_saveState() {
    try {
        var presetEl = document.getElementById('auth-path-preset');
        var customEl = document.getElementById('auth-path-custom');
        var msgEl = document.getElementById('auth-message');
        var resultEl = document.getElementById('auth-result');
        var resAddrEl = document.getElementById('auth-result-address');
        var resMsgEl = document.getElementById('auth-result-message');

        var resultShown = !!(resultEl && resultEl.style.display !== 'none');
        var state = {
            preset: presetEl ? presetEl.value : '84',
            path: customEl ? customEl.value : '',
            message: msgEl ? msgEl.value : '',
            resultShown: resultShown,
            resultAddress: (resultShown && resAddrEl) ? resAddrEl.textContent : '',
            resultMessage: (resultShown && resMsgEl) ? resMsgEl.textContent : '',
            resultSig: resultShown ? (_authLastSignature || '') : ''
        };
        sessionStorage.setItem(AUTH_STATE_KEY, JSON.stringify(state));
    } catch (e) { /* sessionStorage unavailable — degrade silently */ }
}

/** Read the cached Sign-section state, or null if none/invalid. */
function auth_loadState() {
    try {
        var raw = sessionStorage.getItem(AUTH_STATE_KEY);
        if (!raw) return null;
        return JSON.parse(raw);
    } catch (e) { return null; }
}

/** Drop the cached state. Called from the global seed-wipe / lock hooks. */
function auth_clearState() {
    try { sessionStorage.removeItem(AUTH_STATE_KEY); } catch (e) { /* noop */ }
}

function auth_init() {
    var cached = auth_loadState();

    var preset = document.getElementById('auth-path-preset');
    var custom = document.getElementById('auth-path-custom');

    if (cached) {
        // ── Rehydrate Sign section from the per-session cache ──
        if (preset) preset.value = cached.preset || '84';
        if (custom) {
            custom.value = (typeof cached.path === 'string' && cached.path.length)
                ? cached.path
                : (AUTH_PATH_PRESETS[cached.preset] || AUTH_PATH_PRESETS['84']);
        }
        document.getElementById('auth-message').value = cached.message || '';

        // Restore the result card only if a signature was previously generated.
        if (cached.resultShown && cached.resultSig) {
            document.getElementById('auth-result-address').textContent = cached.resultAddress || '';
            document.getElementById('auth-result-message').textContent = cached.resultMessage || '';
            document.getElementById('auth-result-sig').textContent = cached.resultSig || '';
            _authLastSignature = cached.resultSig || '';
            document.getElementById('auth-result').style.display = 'block';
        } else {
            document.getElementById('auth-result').style.display = 'none';
            _authLastSignature = '';
        }
        // The QR is regenerated on demand from _authLastSignature; never restore it open.
        document.getElementById('auth-qr-area').style.display = 'none';
    } else {
        // ── No cache: clean default entry state ──
        if (preset) preset.value = '84';
        if (custom) custom.value = AUTH_PATH_PRESETS['84'];
        document.getElementById('auth-message').value = '';
        document.getElementById('auth-result').style.display = 'none';
        document.getElementById('auth-qr-area').style.display = 'none';
        _authLastSignature = '';
    }

    // Clear verify section so it's always blank on entry
    var va = document.getElementById('auth-verify-address');
    var vm = document.getElementById('auth-verify-message');
    var vs = document.getElementById('auth-verify-sig');
    var vr = document.getElementById('auth-verify-result');
    if (va) va.value = '';
    if (vm) vm.value = '';
    if (vs) vs.value = '';
    if (vr) { vr.style.display = 'none'; vr.textContent = ''; }

    // Populate seed status from vault session
    auth_updateSeedStatus();

    // Derive key from vault seed at the (possibly restored) path. This
    // recomputes #auth-derived-address from the seed + path rather than
    // trusting a cached string, so the live address always matches the
    // currently loaded seed.
    auth_deriveKey();

    // Persist the (re)initialized state so a fresh entry seeds the cache too.
    auth_saveState();
}

/** Update the seed status banner from the vault session */
function auth_updateSeedStatus() {
    var labelEl = document.getElementById('auth-seed-label');
    var fpEl = document.getElementById('auth-seed-fingerprint');
    var statusEl = document.getElementById('auth-seed-status');
    var signBtn = document.getElementById('auth-sign-btn');

    var session = window.SeedSession?.get();

    if (session && session.mnemonic) {
        var wordCount = session.mnemonic.trim().split(/\s+/).length;
        labelEl.textContent = 'Vault seed loaded (' + wordCount + ' words)';
        labelEl.style.color = 'var(--skb-primary)';
        statusEl.style.borderColor = 'var(--skb-primary)';
        signBtn.disabled = false;
        signBtn.style.opacity = '1';

        // Compute master fingerprint if libraries are available
        auth_computeFingerprint(session.mnemonic, fpEl);
    } else {
        labelEl.textContent = 'No master seed loaded';
        labelEl.style.color = 'var(--skb-danger)';
        fpEl.textContent = 'Return to Dashboard and unlock your vault to sign messages.';
        statusEl.style.borderColor = 'var(--skb-danger)';
        signBtn.disabled = true;
        signBtn.style.opacity = '0.4';
    }
}

/** Compute and display the master key fingerprint (first 4 bytes of pubkey hash) */
async function auth_computeFingerprint(mnemonic, fpEl) {
    try {
        var bip39 = window.BtcMath?.bip39;
        var HDKey = window.BtcMath?.HDKey;
        if (!bip39 || !HDKey) { fpEl.textContent = ''; return; }

        var passphrase = window.SafeKeepOS?.getPassphrase() || '';
        var seed = await bip39.mnemonicToSeed(mnemonic, passphrase);
        var master = HDKey.fromMasterSeed(seed);
        var fp = master.fingerprint;
        fpEl.textContent = 'Master fingerprint: ' + fp.toString(16).padStart(8, '0').toUpperCase();
    } catch (e) {
        fpEl.textContent = '';
    }
}

/* The message or path was edited: the signature on screen is for what was there before. */
function auth_signInputsChanged() {
    _authSignSeq++;
    _authLastSignature = '';
    document.getElementById('auth-result').style.display = 'none';
    document.getElementById('auth-qr-area').style.display = 'none';
    auth_saveState();
}

/* A field of Verify a Signature was edited: the last answer no longer applies. */
function auth_verifyInputsChanged() {
    _authVerifySeq++;
    var el = document.getElementById('auth-verify-result');
    el.style.display = 'none';
    el.textContent = '';
}

function auth_onPresetChange() {
    auth_signInputsChanged();
    var preset = document.getElementById('auth-path-preset').value;
    var customInput = document.getElementById('auth-path-custom');
    if (preset !== 'custom') {
        customInput.value = AUTH_PATH_PRESETS[preset] || '';
    } else {
        customInput.value = '';
        customInput.focus();
    }
    auth_deriveKey();
    auth_saveState();
}

var _authDeriveTimer = null;
var _authDeriveSeq = 0;

function auth_onPathChange() {
    auth_signInputsChanged();
    // The old path's key must not sign while the new one is worked out.
    _authDeriveSeq++;
    _authDerivedKey = null;
    _authDerivedAddress = '';
    // If user edits the path manually, switch preset to "custom"
    var customInput = document.getElementById('auth-path-custom');
    var preset = document.getElementById('auth-path-preset');
    var val = customInput.value.trim();
    var matched = false;
    for (var k in AUTH_PATH_PRESETS) {
        if (AUTH_PATH_PRESETS[k] === val) { preset.value = k; matched = true; break; }
    }
    if (!matched) preset.value = 'custom';

    // Debounce: wait 300ms after the user stops typing before deriving.
    // This prevents dozens of async derivations during rapid editing.
    if (_authDeriveTimer) clearTimeout(_authDeriveTimer);
    var addrEl = document.getElementById('auth-derived-address');

    // Immediate feedback: show "Deriving..." while waiting
    if (val && val.length > 1) {
        addrEl.textContent = 'Deriving...';
        addrEl.style.color = 'var(--skb-text-muted)';
    }

    _authDeriveTimer = setTimeout(function() {
        _authDeriveTimer = null;
        auth_deriveKey();
    }, 300);

    // Persist the path immediately (independent of the debounced derivation)
    // so navigating away mid-edit doesn't lose the typed path.
    auth_saveState();
}

/** Validate a BIP-32 path string without throwing.
 *  Returns { valid: true, indices: [...] } or { valid: false, reason: '...' }. */
function auth_validatePath(pathStr) {
    var cleaned = pathStr.trim().replace(/^m\/?/, '');
    if (!cleaned) return { valid: false, reason: 'Empty path' };
    var segments = cleaned.split('/');
    var indices = [];
    for (var i = 0; i < segments.length; i++) {
        var seg = segments[i];
        if (seg === '') return { valid: false, reason: 'Incomplete path (trailing /)' };
        var hardened = seg.endsWith("'") || seg.endsWith('h');
        var numStr = hardened ? seg.slice(0, -1) : seg;
        var num = parseInt(numStr, 10);
        if (numStr === '' || isNaN(num) || num < 0 || num > 2147483647) {
            return { valid: false, reason: 'Invalid segment: ' + seg };
        }
        indices.push(hardened ? (num + 0x80000000) >>> 0 : num);
    }
    return { valid: true, indices: indices };
}

/** Parse a BIP-32 path string into an array of uint32 indices (throws on invalid) */
function auth_parsePath(pathStr) {
    var result = auth_validatePath(pathStr);
    if (!result.valid) throw new Error(result.reason);
    return result.indices;
}

/** Derive a key from the master seed at the given path and compute the address */
function auth_deriveKey() {
    var addrEl = document.getElementById('auth-derived-address');
    var seq = ++_authDeriveSeq;   // an older derivation still running is dropped, whatever the new path
    _authDerivedKey = null;
    _authDerivedAddress = '';

    var pathStr = document.getElementById('auth-path-custom').value.trim();
    if (!pathStr) { addrEl.textContent = ''; return; }

    // Validate before attempting async derivation — gives instant feedback
    var validation = auth_validatePath(pathStr);
    if (!validation.valid) {
        addrEl.textContent = validation.reason;
        addrEl.style.color = 'var(--skb-text-muted)';
        return;
    }

    var session = window.SeedSession?.get();
    if (!session || !session.mnemonic) {
        addrEl.textContent = 'No master seed loaded.';
        addrEl.style.color = 'var(--skb-danger)';
        return;
    }

    // Show loading state and kick off async derivation
    addrEl.textContent = 'Deriving...';
    addrEl.style.color = 'var(--skb-text-muted)';

    auth_deriveKeyAsync(pathStr, session.mnemonic, seq);
}

async function auth_deriveKeyAsync(pathStr, mnemonic, seq) {
    var addrEl = document.getElementById('auth-derived-address');
    try {
        var bip39 = window.BtcMath?.bip39;
        var HDKey = window.BtcMath?.HDKey;
        var btc = window.BtcMath?.btcSigner;
        if (!bip39 || !HDKey || !btc) throw new Error('Crypto libraries not loaded.');

        var passphrase = window.SafeKeepOS?.getPassphrase() || '';
        var seed = await bip39.mnemonicToSeed(mnemonic, passphrase);

        // If the user has already typed a newer path while we awaited, discard this result
        if (seq !== undefined && seq !== _authDeriveSeq) return;

        var master = HDKey.fromMasterSeed(seed);

        var indices = auth_parsePath(pathStr);
        var child = master;
        for (var i = 0; i < indices.length; i++) {
            child = child.deriveChild(indices[i]);
        }

        // Final staleness check after derivation
        if (seq !== undefined && seq !== _authDeriveSeq) return;

        _authDerivedKey = child;

        // Determine address type from path
        var firstIndex = indices.length > 0 ? (indices[0] & 0x7fffffff) : 84;
        var address = '';
        if (firstIndex === 86) {
            // Taproot: x-only pubkey
            var xOnly = child.publicKey.slice(1, 33);
            address = btc.p2tr(xOnly).address;
        } else if (firstIndex === 49) {
            address = btc.p2sh(btc.p2wpkh(child.publicKey)).address;
        } else if (firstIndex === 44) {
            address = btc.p2pkh(child.publicKey).address;
        } else {
            // Default: native segwit
            address = btc.p2wpkh(child.publicKey).address;
        }

        _authDerivedAddress = address;
        addrEl.textContent = address;
        addrEl.style.color = 'var(--skb-primary)';
    } catch (e) {
        // Only show error if this is still the latest derivation request
        if (seq !== undefined && seq !== _authDeriveSeq) return;
        addrEl.textContent = 'Derivation error: ' + e.message;
        addrEl.style.color = 'var(--skb-danger)';
        _authDerivedKey = null;
        _authDerivedAddress = '';
    }
}

/**
 * BIP-322 tagged hash: SHA256(SHA256("BIP0322-signed-message") || SHA256("BIP0322-signed-message") || message)
 * This follows the BIP-340 tagged hash convention.
 */
async function auth_taggedHash(tag, data) {
    var tagBytes = new TextEncoder().encode(tag);
    var tagHash = new Uint8Array(await crypto.subtle.digest('SHA-256', tagBytes));
    var combined = new Uint8Array(tagHash.length + tagHash.length + data.length);
    combined.set(tagHash, 0);
    combined.set(tagHash, tagHash.length);
    combined.set(data, tagHash.length * 2);
    return new Uint8Array(await crypto.subtle.digest('SHA-256', combined));
}

/** Bitcoin double-SHA256. Returns a 32-byte Uint8Array. */
async function auth_sha256d(bytes) {
    var first  = await crypto.subtle.digest('SHA-256', bytes);
    var second = await crypto.subtle.digest('SHA-256', first);
    return new Uint8Array(second);
}

/**
 * Reverse the byte order of a Uint8Array (returns a fresh array,
 * does not mutate). Used to convert between Bitcoin's two
 * conventions for a "txid":
 *
 *   internal byte order  = the raw sha256d output of the tx serialization.
 *                          This is what goes on the wire in vin[N].prevout.hash.
 *   display byte order   = the reverse of the above. This is what humans
 *                          see in block explorers and what most APIs use
 *                          when accepting a "txid" string from a user.
 *
 * @scure/btc-signer's `addInput({ txid })` expects DISPLAY-order
 * bytes and reverses them internally before placing them on the
 * wire. So when we already hold the internal-order sha256d (what
 * BIP-322 needs the wire to carry verbatim), we have to reverse
 * it BEFORE handing it to addInput so btc-signer's reversal
 * cancels ours out and the wire ends up with the raw sha256d.
 *
 * This was the residual byte-level mismatch behind 0007: the
 * library's reversal silently flipped the prevout.hash, producing
 * a different sighash from every spec-compliant external verifier.
 */
function auth_reverseBytes(bytes) {
    var out = new Uint8Array(bytes.length);
    for (var i = 0; i < bytes.length; i++) out[i] = bytes[bytes.length - 1 - i];
    return out;
}

/**
 * Compute the BIP-322 prevHash — the txid of the virtual `to_spend`
 * transaction, in internal byte order (NOT display-reversed). This
 * is the exact value `to_sign.vin[0].prevout.hash` must carry.
 *
 * Why this helper exists: an earlier version of the signer used a
 * shortcut — `sha256d(toSpendScriptSig)` — instead of hashing the
 * full to_spend serialization. That shortcut produced a value no
 * other implementation would ever compute, so signatures only
 * verified inside our own echo chamber. This helper builds the
 * to_spend transaction with EVERY field pinned to the BIP-322
 * spec value (no library defaults), serializes it, and double-
 * SHA256s the result.
 *
 * BIP-322 contract for the to_spend transaction:
 *   nVersion          = 0
 *   nLockTime         = 0
 *   vin.length        = 1
 *   vin[0].prevout.hash  = 0x00…00 (32 zero bytes)
 *   vin[0].prevout.n     = 0xFFFFFFFF
 *   vin[0].scriptSig     = OP_0 PUSH32 <messageHash>
 *   vin[0].nSequence     = 0
 *   vin[0].nWitness      = (empty — to_spend never has a witness)
 *   vout.length       = 1
 *   vout[0].nValue       = 0
 *   vout[0].scriptPubKey = messageChallenge (= the address's
 *                          output script — what `btc.pXxx(...).script`
 *                          returns).
 */
async function auth_buildBip322PrevHash(addressScript, messageHash, btc) {
    // scriptSig per BIP-322: OP_0 (0x00) + PUSH32 (0x20) + 32 bytes
    var toSpendScriptSig = new Uint8Array(34);
    toSpendScriptSig[0] = 0x00; // OP_0
    toSpendScriptSig[1] = 0x20; // PUSH 32 bytes
    toSpendScriptSig.set(messageHash, 2);

    // Construct the to_spend tx with EVERY spec field made
    // explicit. @scure/btc-signer would otherwise default to
    // version=2 and sequence=0xFFFFFFFF (DEFAULT_VERSION /
    // DEFAULT_SEQUENCE in transaction.js); both are baked into
    // the legacy tx serialization and therefore into the txid,
    // so default-behavior produces a prevHash that no spec-
    // compliant verifier (Sparrow, Bitcoin Core reference impl)
    // will ever match.
    var toSpend = new btc.Transaction({
        version: 0,                 // BIP-322: nVersion = 0
        lockTime: 0,                // BIP-322: nLockTime = 0
        allowUnknownOutputs: true   // accept the OP_RETURN-style outputs
                                    // BIP-322 demands without library push-back
    });
    // IMPORTANT — add the output BEFORE the input.
    // @scure/btc-signer treats `finalScriptSig` on an input as
    // "this input has been signed" and will then reject any
    // subsequent addOutput call with "Tx has signed outputs,
    // cannot add new one". Adding the output first sidesteps that
    // ordering check; the on-the-wire serialization is identical.
    toSpend.addOutput({
        script: addressScript,      // BIP-322: scriptPubKey = messageChallenge
        amount: BigInt(0)           // BIP-322: nValue = 0
    });
    toSpend.addInput({
        txid: new Uint8Array(32),   // BIP-322: prevout.hash = 32 zeros
        index: 0xFFFFFFFF,          // BIP-322: prevout.n = 0xFFFFFFFF
        sequence: 0,                // BIP-322: nSequence = 0
        finalScriptSig: toSpendScriptSig
    });

    // Serialize WITH scriptSig, WITHOUT segwit witness (to_spend
    // has no witness). This matches Bitcoin's pre-segwit txid
    // computation, which is what every BIP-322 implementation
    // double-SHA256s to derive the prevHash.
    var rawBytes = toSpend.toBytes(true, false);
    return await auth_sha256d(rawBytes);
}

/** BIP-322 "simple" sign */
async function auth_sign() {
    var resultEl = document.getElementById('auth-result');
    resultEl.style.display = 'none';
    var seq = ++_authSignSeq;

    try {
        var session = window.SeedSession?.get();
        if (!session || !session.mnemonic) {
            throw new Error('No master seed loaded. Return to Dashboard and unlock your vault first.');
        }
        if (!_authDerivedKey || !_authDerivedKey.privateKey) {
            throw new Error('The address for this path isn’t ready. Check the derivation path, then try again.');
        }

        var message = document.getElementById('auth-message').value;
        if (message.length === 0) {
            throw new Error('Please enter a message to sign.');
        }

        var btc = window.BtcMath?.btcSigner;
        if (!btc) throw new Error('btc-signer not loaded.');

        var messageBytes = new TextEncoder().encode(message);
        var messageHash = await auth_taggedHash('BIP0322-signed-message', messageBytes);

        // Determine script type from path
        var pathStr = document.getElementById('auth-path-custom').value.trim();
        var indices = auth_parsePath(pathStr);
        var firstIndex = indices.length > 0 ? (indices[0] & 0x7fffffff) : 84;

        var signature;

        if (firstIndex === 86) {
            // Taproot (BIP-86): Schnorr keyspend
            // Build a minimal to_sign transaction and sign with Schnorr
            var xOnly = _authDerivedKey.publicKey.slice(1, 33);
            var p2trOutput = btc.p2tr(xOnly);

            // Compute the BIP-322 prevHash from a real, spec-compliant
            // to_spend tx. Mirrors what every external verifier
            // (Sparrow, Bitcoin Core's reference impl) computes —
            // see auth_buildBip322PrevHash for the spec contract.
            var prevHash = await auth_buildBip322PrevHash(
                p2trOutput.script, messageHash, btc
            );

            // Build the to_sign tx with EVERY spec field made
            // explicit. Without these overrides @scure/btc-signer
            // would default version=2 and sequence=0xFFFFFFFF, both
            // baked into the BIP-341 sighash and therefore into the
            // signature — silently producing off-spec output.
            var tx = new btc.Transaction({
                version: 0,                 // BIP-322: nVersion = 0
                lockTime: 0,                // BIP-322: nLockTime = 0
                allowUnknownOutputs: true   // accept the OP_RETURN output
            });

            tx.addInput({
                // btc-signer reverses `txid` internally (it expects
                // display-order bytes), so we pre-reverse the raw
                // sha256d to make the round trip a no-op. The wire
                // prevout.hash then carries the raw sha256d that
                // BIP-322 / Bitcoin standard mandates. See the long
                // comment on auth_reverseBytes for the convention.
                txid: auth_reverseBytes(prevHash),  // BIP-322: prevout.hash = txid(to_spend)
                index: 0,                   // BIP-322: prevout.n = 0
                sequence: 0,                // BIP-322: nSequence = 0
                witnessUtxo: {
                    script: p2trOutput.script,
                    amount: BigInt(0)       // BIP-322: utxo's amount = 0
                },
                tapInternalKey: xOnly
            });

            tx.addOutput({
                script: new Uint8Array([0x6a]),  // BIP-322: scriptPubKey = OP_RETURN
                amount: BigInt(0)                // BIP-322: nValue = 0
            });

            tx.signIdx(_authDerivedKey.privateKey, 0);
            tx.finalize();

            // Extract the witness — for taproot it's [schnorr_sig]
            var wit = tx.getInput(0).finalScriptWitness;
            if (wit && wit.length > 0) {
                signature = auth_encodeWitness(wit);
            } else {
                throw new Error('Taproot signing produced no witness data.');
            }

        } else if (firstIndex === 84) {
            // Native SegWit (P2WPKH): ECDSA witness [sig, pubkey]
            var p2wpkhOutput = btc.p2wpkh(_authDerivedKey.publicKey);

            // Spec-compliant prevHash — see Taproot branch comment
            // above and auth_buildBip322PrevHash for the contract.
            var prevHash2 = await auth_buildBip322PrevHash(
                p2wpkhOutput.script, messageHash, btc
            );

            // to_sign with strict BIP-322 parameters. Same explicit
            // overrides as the Taproot branch — never let the
            // library defaults silently choose version=2 or
            // sequence=0xFFFFFFFF, both of which feed into the
            // BIP-143 sighash and would otherwise produce
            // signatures that only verify in our own echo chamber.
            var tx2 = new btc.Transaction({
                version: 0,                 // BIP-322: nVersion = 0
                lockTime: 0,                // BIP-322: nLockTime = 0
                allowUnknownOutputs: true
            });

            tx2.addInput({
                // Pre-reverse — see Taproot branch above and the
                // auth_reverseBytes doc-comment for the convention.
                // Without this, btc-signer reverses our raw sha256d
                // again on its way to the wire, putting display-
                // order bytes in prevout.hash and producing a
                // sighash that no spec-compliant external verifier
                // (Sparrow, Bitcoin Core reference impl) agrees with.
                txid: auth_reverseBytes(prevHash2),  // BIP-322: prevout.hash = txid(to_spend)
                index: 0,                   // BIP-322: prevout.n = 0
                sequence: 0,                // BIP-322: nSequence = 0
                witnessUtxo: {
                    script: p2wpkhOutput.script,
                    amount: BigInt(0)
                }
            });

            tx2.addOutput({
                script: new Uint8Array([0x6a]),  // BIP-322: scriptPubKey = OP_RETURN
                amount: BigInt(0)                // BIP-322: nValue = 0
            });

            tx2.signIdx(_authDerivedKey.privateKey, 0);
            tx2.finalize();

            var wit2 = tx2.getInput(0).finalScriptWitness;
            if (wit2 && wit2.length > 0) {
                signature = auth_encodeWitness(wit2);
            } else {
                throw new Error('SegWit signing produced no witness data.');
            }

        } else {
            throw new Error(
                'BIP-322 signing is currently supported for Native SegWit (BIP-84) and Taproot (BIP-86) addresses. ' +
                'Legacy and Nested SegWit addresses use the older Electrum/Bitcoin Core signmessage format.'
            );
        }

        // BIP-322 v1.0.0 (Status: Complete, 2026-04-15) made the variant
        // prefix mandatory: a "simple" signature is the base64 witness
        // prepended with the 3-char human-readable prefix "smp". Apply it
        // once here so the read-only text field, the _authLastSignature
        // cache, and the QR deep-link payload all carry the spec-compliant
        // prefixed string. (Pre-final verifiers assume "simple" when no
        // prefix is present; Sparrow 2.4.x+ follows the finalized spec.)
        signature = 'smp' + signature;

        if (seq !== _authSignSeq) return;   // edited while it was being signed
        // Show result
        _authLastSignature = signature;
        document.getElementById('auth-result-address').textContent = _authDerivedAddress;
        document.getElementById('auth-result-message').textContent = message;
        document.getElementById('auth-result-sig').textContent = signature;
        document.getElementById('auth-qr-area').style.display = 'none';
        resultEl.style.display = 'block';
        // Cache the generated signature + inputs so it survives navigation.
        auth_saveState();
        showStatus('Message signed successfully.', 'success');

    } catch (e) {
        if (seq !== _authSignSeq) return;
        showStatus('Signing failed: ' + e.message, 'error');
    }
}

/** Encode witness stack items into a single buffer, then base64 encode.
 *  BIP-322 simple format: just the serialized witness (count + items) */
function auth_encodeWitness(witnessItems) {
    // Calculate total size
    var totalLen = 0;
    // Compact size for item count
    totalLen += 1; // assume < 253 items
    for (var i = 0; i < witnessItems.length; i++) {
        var item = witnessItems[i];
        totalLen += auth_compactSizeLen(item.length) + item.length;
    }

    var buf = new Uint8Array(totalLen);
    var offset = 0;

    // Item count
    buf[offset++] = witnessItems.length;

    for (var j = 0; j < witnessItems.length; j++) {
        var data = witnessItems[j];
        offset = auth_writeCompactSize(buf, offset, data.length);
        buf.set(data, offset);
        offset += data.length;
    }

    return auth_base64Encode(buf.slice(0, offset));
}

function auth_compactSizeLen(n) {
    if (n < 0xfd) return 1;
    if (n <= 0xffff) return 3;
    return 5;
}

function auth_writeCompactSize(buf, offset, n) {
    if (n < 0xfd) {
        buf[offset] = n;
        return offset + 1;
    } else if (n <= 0xffff) {
        buf[offset] = 0xfd;
        buf[offset + 1] = n & 0xff;
        buf[offset + 2] = (n >> 8) & 0xff;
        return offset + 3;
    } else {
        buf[offset] = 0xfe;
        buf[offset + 1] = n & 0xff;
        buf[offset + 2] = (n >> 8) & 0xff;
        buf[offset + 3] = (n >> 16) & 0xff;
        buf[offset + 4] = (n >> 24) & 0xff;
        return offset + 5;
    }
}

function auth_base64Encode(bytes) {
    var binary = '';
    for (var i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

function auth_base64Decode(str) {
    var binary = atob(str);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

function auth_copy() {
    if (!_authLastSignature) return;
    navigator.clipboard.writeText(_authLastSignature).then(function() {
        showStatus('Signature copied to clipboard.', 'success');
    }).catch(function() {
        showStatus('Copy failed — please select and copy manually.', 'error');
    });
}

function auth_showQR() {
    var area = document.getElementById('auth-qr-area');
    if (area.style.display !== 'none') {
        area.style.display = 'none';
        return;
    }
    if (!_authLastSignature) return;

    // ── Air-gap verification bridge ──────────────────────────────────────
    // Instead of encoding the raw base64 signature, bundle the full
    // attestation (address + message + signature) into a deep-link to the
    // online verifier so a phone can scan once and check the signature
    // without any manual copy/paste across the air gap.
    //
    // SECURITY: address, message, and signature are all NON-SECRET data —
    // they are exactly what a verifier needs and what BIP-322 is designed
    // to publish. The private key / seed are never part of this payload.
    //
    // encodeURIComponent escapes the base64 alphabet's reserved query
    // characters ('+' -> %2B, '/' -> %2F, '=' -> %3D) plus any punctuation
    // in the message, so the values survive the query string intact.
    var address = (document.getElementById('auth-result-address').textContent || '').trim();
    var message = document.getElementById('auth-result-message').textContent || '';
    var verifyUrl = 'https://verify.safekeepbitcoin.com/?address=' + encodeURIComponent(address) +
                    '&msg=' + encodeURIComponent(message) +
                    '&sig=' + encodeURIComponent(_authLastSignature);

    var canvas = document.getElementById('auth-qr-canvas');
    window.QRCode.toCanvas(canvas, verifyUrl, {
        width: 280,
        margin: 2,
        color: { dark: '#000000', light: '#ffffff' }
    }).then(function() {
        area.style.display = 'block';
    }).catch(function(err) {
        showStatus('QR generation failed: ' + err.message, 'error');
    });
}

/** BIP-322 "simple" verification.
 *
 *  IMPORTANT — this used to be a structural check only: it decoded the
 *  witness, confirmed the embedded pubkey hashed to the supplied address,
 *  and then declared success. That meant the message text was never fed
 *  into a CHECKSIG operation, so flipping a single character of the
 *  plaintext (or even replacing the message entirely) still verified
 *  "valid". That is a critical security flaw for an attestation tool.
 *
 *  This implementation now reconstructs the BIP-322 virtual `to_spend`
 *  and `to_sign` transactions exactly as `auth_sign` does, recomputes the
 *  BIP-143 sighash, and runs a real `secp256k1.verify(derSig, sighash,
 *  pubkey)` call. If the message, address, signature, or embedded pubkey
 *  is altered by a single byte, the resulting sighash changes and the
 *  ECDSA check will fail. */
async function auth_verify() {
    var resultEl = document.getElementById('auth-verify-result');
    var seq = ++_authVerifySeq;
    resultEl.style.display = 'none';

    try {
        var address = document.getElementById('auth-verify-address').value.trim();
        var message = document.getElementById('auth-verify-message').value;
        var sigB64 = document.getElementById('auth-verify-sig').value.trim();

        // Note: empty message is intentionally allowed — BIP-322's
        // own test vectors include the empty-string case. We only
        // require an address and a signature blob; an empty message
        // string will hash to a deterministic BIP-322 messageHash
        // and the cryptographic check below will pass or fail on
        // its own merits.
        if (!address || !sigB64) {
            throw new Error('Address and signature are required.');
        }

        // BIP-322 v1.0.0 prepends a 3-char human-readable variant prefix
        // (smp = simple, ful = full, pof = proof-of-funds) to the base64
        // signature. Strip a recognized "smp" prefix before decoding so we
        // can verify our own — and Sparrow 2.4.x+ — finalized-spec output.
        // A genuinely unprefixed simple witness always base64-encodes to a
        // leading 'A' (the witness item count 0x01/0x02 has its top 6 bits
        // zero), so a leading "smp" can never collide with a real unprefixed
        // signature. Unprefixed blobs remain accepted as the simple variant
        // (the spec's pre-finalization backward-compatibility allowance).
        var _authSigVariant = sigB64.slice(0, 3);
        if (_authSigVariant === 'smp') {
            sigB64 = sigB64.slice(3);
        } else if (_authSigVariant === 'ful' || _authSigVariant === 'pof') {
            throw new Error('This is a BIP-322 "' + _authSigVariant + '" (full / proof-of-funds) ' +
                'signature. This tool verifies the "simple" (smp) variant only.');
        }

        var btc = window.BtcMath?.btcSigner;
        var secp = window.BtcMath?.secp256k1;
        if (!btc) throw new Error('btc-signer not loaded.');
        if (!secp) throw new Error('secp256k1 verifier not loaded.');

        // ── 1. Decode the witness blob ─────────────────────────────────
        var witBytes;
        try {
            witBytes = auth_base64Decode(sigB64);
        } catch (decodeErr) {
            throw new Error('Signature is not valid base64.');
        }
        if (witBytes.length < 2) {
            throw new Error('Signature payload is too short to contain a witness.');
        }

        var offset = 0;
        var itemCount = witBytes[offset++];
        if (itemCount === 0 || itemCount >= 0xfd) {
            // BIP-322 simple uses tiny witness stacks (1 or 2 items). A
            // count of 0 or a multi-byte CompactSize here is malformed.
            throw new Error('Malformed witness: unexpected item count.');
        }

        var items = [];
        for (var i = 0; i < itemCount; i++) {
            if (offset >= witBytes.length) throw new Error('Truncated witness stack.');
            var len = witBytes[offset];
            if (len < 0xfd) {
                offset += 1;
            } else if (len === 0xfd) {
                if (offset + 3 > witBytes.length) throw new Error('Truncated witness length prefix.');
                len = witBytes[offset + 1] | (witBytes[offset + 2] << 8);
                offset += 3;
            } else {
                throw new Error('Witness item too large.');
            }
            if (offset + len > witBytes.length) throw new Error('Truncated witness item.');
            items.push(witBytes.slice(offset, offset + len));
            offset += len;
        }
        if (offset !== witBytes.length) {
            throw new Error('Trailing bytes after witness stack — refusing to verify a malformed signature.');
        }

        // ── 2. Build the BIP-322 message hash ──────────────────────────
        // Reused below to derive the prevHash via auth_buildBip322PrevHash.
        var messageBytes = new TextEncoder().encode(message);
        var messageHash = await auth_taggedHash('BIP0322-signed-message', messageBytes);

        // ── 3. Branch by address type ──────────────────────────────────
        if (address.startsWith('bc1q')) {
            // ── P2WPKH (Native SegWit, BIP-84) ─────────────────────────
            // Expected witness: [ derSig || sighashType, compressedPubkey ]
            if (items.length !== 2) {
                throw new Error('P2WPKH witness must have exactly 2 items (signature + pubkey); got ' + items.length + '.');
            }

            var sigWithType = items[0];
            var pubkey      = items[1];

            if (sigWithType.length < 9 || sigWithType.length > 73) {
                throw new Error('DER signature length out of range: ' + sigWithType.length);
            }
            if (pubkey.length !== 33 || (pubkey[0] !== 0x02 && pubkey[0] !== 0x03)) {
                throw new Error('Witness pubkey is not a 33-byte compressed secp256k1 point.');
            }

            var derSig = sigWithType.slice(0, sigWithType.length - 1);
            var sighashType = sigWithType[sigWithType.length - 1];
            // BIP-322 reference signatures use SIGHASH_ALL. Refuse anything
            // else so an attacker can't smuggle in a SIGHASH_NONE signature
            // that effectively binds to nothing.
            if (sighashType !== 0x01) {
                throw new Error('Unexpected sighash flag 0x' + sighashType.toString(16) + ' (expected SIGHASH_ALL).');
            }

            // Address binding: the pubkey in the witness MUST hash to the
            // address the user pasted. Without this, an attacker could
            // attach any valid signature for any pubkey.
            var p2wpkhOut;
            try {
                p2wpkhOut = btc.p2wpkh(pubkey);
            } catch (e) {
                throw new Error('Failed to derive P2WPKH script from witness pubkey: ' + e.message);
            }
            if (p2wpkhOut.address !== address) {
                throw new Error('Public key in witness does not match the given address. Expected ' + p2wpkhOut.address);
            }

            // ── Reconstruct the to_sign transaction (mirrors auth_sign) ─
            // The prevout txid is the BIP-322 spec value: sha256d of the
            // fully-serialized to_spend tx. auth_buildBip322PrevHash pins
            // every field of to_spend (version=0, sequence=0, prevout
            // hash=zeros, prevout n=0xFFFFFFFF, scriptSig=OP_0 PUSH32
            // messageHash, output value=0, scriptPubKey=address script)
            // so this prevHash will agree with what any spec-compliant
            // verifier (Sparrow, Bitcoin Core's reference impl)
            // independently computes.
            var prevHash = await auth_buildBip322PrevHash(
                p2wpkhOut.script, messageHash, btc
            );

            // Build to_sign with the same strict overrides used by
            // auth_sign. Letting @scure/btc-signer's defaults
            // (version=2, sequence=0xFFFFFFFF) leak through here
            // would silently shift the sighash and cause valid
            // sigs from spec-compliant signers to fail verification
            // — exactly the echo-chamber failure mode this commit
            // is fixing.
            var tx = new btc.Transaction({
                version: 0,                 // BIP-322: nVersion = 0
                lockTime: 0,                // BIP-322: nLockTime = 0
                allowUnknownOutputs: true
            });
            tx.addInput({
                // Pre-reverse — see auth_reverseBytes doc-comment.
                // sign and verify must use the SAME pre-reversal so
                // the wire prevout.hash (and therefore the sighash)
                // is identical on both sides; otherwise even our
                // own valid signatures would fail to verify.
                txid: auth_reverseBytes(prevHash),  // BIP-322: prevout.hash = txid(to_spend)
                index: 0,                   // BIP-322: prevout.n = 0
                sequence: 0,                // BIP-322: nSequence = 0
                witnessUtxo: {
                    script: p2wpkhOut.script,
                    amount: BigInt(0)
                }
            });
            tx.addOutput({
                script: new Uint8Array([0x6a]),  // BIP-322: scriptPubKey = OP_RETURN
                amount: BigInt(0)                // BIP-322: nValue = 0
            });

            // BIP-143 sighash. For a P2WPKH input the script code passed
            // here must be the implicit P2PKH form; @scure/btc-signer's
            // preimageWitnessV0 expects exactly that, so build it from
            // the witness program hash.
            var pkhScript = new Uint8Array(25);
            pkhScript[0] = 0x76;                  // OP_DUP
            pkhScript[1] = 0xa9;                  // OP_HASH160
            pkhScript[2] = 0x14;                  // PUSH 20
            pkhScript.set(p2wpkhOut.hash, 3);     // <pkh>
            pkhScript[23] = 0x88;                 // OP_EQUALVERIFY
            pkhScript[24] = 0xac;                 // OP_CHECKSIG

            var sighash = tx.preimageWitnessV0(0, pkhScript, sighashType, BigInt(0));

            // ── Strict cryptographic check ─────────────────────────────
            // `prehash: false`: we have already produced the final 32-byte
            // digest ourselves; without this flag noble would sha256 the
            // input again.
            // `format: 'der'`: Bitcoin signatures are DER-encoded; noble
            // defaults to 64-byte compact form which would reject a valid
            // BIP-322 sig as "wrong length".
            // `lowS: true`: the finalized BIP-322 (v1.0.0, 2026-04) lists
            // LOW_S among its REQUIRED verification rules — a high-S ECDSA
            // signature must be reported invalid. (A high-S sig can only be
            // made by malleating a genuine signature from the same key, so
            // this is conformance, not a forgery fix; our own signer only
            // ever produces low-S.)
            var ok = false;
            try {
                ok = secp.verify(derSig, sighash, pubkey, { prehash: false, format: 'der', lowS: true });
            } catch (e) {
                throw new Error('Signature failed to parse as DER ECDSA: ' + e.message);
            }
            if (!ok) {
                throw new Error('Signature does not match the supplied message and address.');
            }

            if (seq !== _authVerifySeq) return;   // edited meanwhile
            resultEl.style.display = 'block';
            resultEl.style.color = 'var(--skb-primary)';
            resultEl.textContent = '✓ Valid BIP-322 signature — message is cryptographically bound to ' + address.slice(0, 12) + '…';

        } else if (address.startsWith('bc1p')) {
            // ── P2TR (Taproot, BIP-86) ─────────────────────────────────
            // Full BIP-341 keypath verification (Schnorr against the
            // tweaked output key, with the BIP-341 sighash) is not yet
            // wired up. Refuse loudly rather than green-light a Taproot
            // signature we cannot actually validate — that was the old
            // bug that allowed altered messages to verify.
            throw new Error(
                'Taproot (bc1p…) signature verification is not yet implemented in this build. ' +
                'A structural check would not actually prove the message is signed, so verification has been refused. ' +
                'Use a Native SegWit (bc1q…) address for now.'
            );

        } else {
            throw new Error(
                'Unsupported address format. This verifier currently supports Native SegWit (bc1q…) BIP-322 signatures only.'
            );
        }

    } catch (e) {
        if (seq !== _authVerifySeq) return;
        resultEl.style.display = 'block';
        resultEl.style.color = 'var(--skb-danger)';
        resultEl.textContent = '✗ Verification failed: ' + e.message;
    }
}


