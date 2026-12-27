// ----------------------------------------------------------------------
// Shared seed finalization.
//
// Takes a ready 16- or 32-byte entropy buffer, derives the BIP-39
// mnemonic, and routes it per eob_context — IDENTICALLY for both the
// manual Forge (eob_forgeSeed: SHA-256(label || CSPRNG || SHA-256(pool)))
// and the one-click easy button (eob_generateSecureSeed: hardened CSPRNG).
// Centralizing this guarantees the easy button "outputs the seed phrase
// exactly as the manual tools do".
//
//   onboarding → SafeKeepOS.restoreMasterSeed (or _ephemeralCommitSeed)
//                → transitionToBackup. Returns false ONLY if the disk-write
//                verification fails (caller re-enables its trigger button).
//   forge      → render Hex / Binary / word-grid into #eob-forge-result.
//
// Throws on hard errors (missing BIP-39 lib, mnemonic failure) for the
// caller's catch. Zeroizes `entropy` once it has been consumed.
// ----------------------------------------------------------------------
async function _eobFinalizeEntropy(entropy) {
    var bip39 = window.BtcMath?.bip39;
    var wordlist = window.BtcMath?.wordlist;
    if (!bip39 || !wordlist) throw new Error('BIP-39 library not available');

    // Pass the raw entropy bytes DIRECTLY into BIP-39 mnemonic generation —
    // same call the manual tools use. NOTE: do not zeroize `entropy` yet;
    // the dashboard branch needs the raw bytes to render Hex/Binary.
    var mnemonic = bip39.entropyToMnemonic(entropy, wordlist);
    if (!mnemonic) throw new Error('Mnemonic generation failed.');

    // Stop camera + detach listeners. No-op for the easy path (it never
    // started them), but safe and keeps the manual path's behavior.
    eob_cleanup();

    // ---- CONTEXT-AWARE ROUTING ----
    if (eob_context === 'onboarding') {
        // ONBOARDING: save as master seed → backup screen → dashboard.
        // Onboarding doesn't display raw bytes, so zero `entropy` now.
        entropy.fill(0);
        // CIRCUIT BREAKER: ephemeral boot MUST NEVER call SafeKeepOS.
        var result = _isEphemeralBoot()
            ? await _ephemeralCommitSeed(mnemonic)
            : await window.SafeKeepOS.restoreMasterSeed(mnemonic);
        _showDiskVerification(result.diskVerified);

        // HARD STOP: if disk write failed, do NOT proceed.
        if (result.diskVerified === false) {
            if (_SKB_DEV_MODE) {
                console.warn('DEV MODE: Simulated successful vault write (Forge onboarding)');
            } else {
                showStatus('Seed generated but disk write FAILED. Do not proceed until resolved.', 'error');
                return false;
            }
        }

        _seedIsNew = true;
        _pendingBackupSeed = result;
        // Tag how the entropy was produced so the backup screen can show the
        // "Hybrid Entropy Applied" badge only for the hardened 1-click path.
        try { if (result) result.entropyMode = _eobEntropyMode; } catch (_) {}
        // Clear the full-screen wizard class — backup screen and dashboard
        // render with normal layout.
        document.body.classList.remove('onboarding-forge');
        transitionToBackup(result);
        showStatus('Master seed created — write down your backup words.', 'success');
        return true;
    }

    // FORGE (dashboard): display results in-place.
    _eobForgedMnemonic = mnemonic;

    // Raw hex — compute BEFORE zeroizing entropy. In Verifiable Dice the seed
    // is the SHA-256 of the rolls (cut to the seed's length), which is the one
    // case the hex can be checked against something, so say so.
    var hexStr = Array.from(entropy).map(function(b) { return b.toString(16).padStart(2, '0'); }).join('');
    document.getElementById('eob-result-hex').textContent = hexStr;
    var hexLabel = document.getElementById('eob-result-hex-label');
    if (hexLabel) {
        hexLabel.textContent = (_eobVerifiable && _eobEntropyMode !== 'hardened')
            ? 'Raw Hex: the SHA-256 of your rolls, written as one line of digits' + (entropy.length < 32 ? ' (its first ' + (entropy.length * 2) + ' hex digits)' : '')
            : 'Raw Hex';
    }
    // The details start closed for every new seed.
    var techBox = document.getElementById('eob-result-tech');
    if (techBox) techBox.open = false;

    // Raw binary — compute BEFORE zeroizing entropy.
    var binStr = Array.from(entropy).map(function(b) { return b.toString(2).padStart(8, '0'); }).join(' ');
    document.getElementById('eob-result-bin').textContent = binStr;

    // Entropy rendered to the DOM — safe to zero the buffer now (cuts the
    // in-RAM lifetime of the raw bytes; the user-visible strings persist).
    entropy.fill(0);

    // BIP-39 word grid (uses .bip85-out-grid layout).
    var words = mnemonic.split(' ');
    var gridHtml = '';
    for (var w = 0; w < words.length; w++) {
        gridHtml += '<div class="bip85-out-cell">' +
            '<span class="bip85-out-num">' + (w + 1) + '.</span>' +
            '<div class="bip85-out-word">' + words[w] + '</div>' +
            '</div>';
    }
    document.getElementById('eob-result-words').innerHTML = gridHtml;

    // Hybrid-entropy badge: show ONLY for the hardened 1-click path. This runs
    // on EVERY dashboard finalize (easy AND manual Forge), so a subsequent
    // manual generation re-renders the area and hides the badge — enforcing
    // mutual exclusion with the manual entropy tools.
    var _eobBadge = document.getElementById('eob-entropy-badge');
    if (_eobBadge) {
        _eobBadge.style.display = (_eobEntropyMode === 'hardened') ? 'flex' : 'none';
    }

    _eobSvReset();
    document.getElementById('eob-forge-result').style.display = 'block';
    showStatus('Seed generated! Review your results below.', 'success');
    return true;
}

// --- Easy Button: one-click CSPRNG seed generation ---
//
// The frictionless default path. Draws the exact entropy length straight
// from the browser's CSPRNG (16 bytes / 128 bits for 12 words, 32 bytes /
// 256 bits for 24 words, keyed off the word-count toggle via
// _targetEntropyBits) and hands it DIRECTLY to the shared finalize path.
// No manual pool, dice, mouse, or webcam required.
async function eob_generateSecureSeed() {
    if (_eobForging) return;        // share the in-flight guard with eob_forgeSeed
    _eobForging = true;
    var btn = document.getElementById('eob-easy-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Generating…'; }
    try {
        // 16 bytes for 128-bit (12-word), 32 bytes for 256-bit (24-word).
        var entropyLength = _targetEntropyBits === 128 ? 16 : 32;
        // Hardened 1-click entropy: a full CSPRNG draw salted with background
        // noise (timing + pointer + viewport) via SHA-256. Provably never
        // weaker than the raw CSPRNG draw (see shared/entropy-harden.js).
        // If the wrapper isn't loaded, it refuses (as the Forge does): never
        // an unchecked raw draw.
        if (typeof window.generateHardenedEntropy !== 'function') throw new Error('Seed generation stopped: the checked random number source (entropy-harden.js) is not loaded. Rebuild the app.');
        var entropy = await window.generateHardenedEntropy(entropyLength);
        _eobEntropyMode = 'hardened';

        await _eobFinalizeEntropy(entropy);
        // Whether finalize committed (onboarding → navigated to backup) or
        // displayed the result (dashboard) or reported a disk failure, the
        // easy button stays available so the user can regenerate / retry.
        if (btn) { btn.disabled = false; btn.textContent = 'Generate Secure Seed'; }
    } catch (err) {
        showStatus('Secure seed generation failed: ' + err.message, 'error');
        if (btn) { btn.disabled = false; btn.textContent = 'Generate Secure Seed'; }
    } finally {
        _eobForging = false;
    }
}

// --- Finalization: Forge Seed (context-aware) ---
var _eobForging = false;
// Tracks how the entropy for the in-flight generation was produced, so the
// backup screen can show the "Hybrid Entropy Applied" badge ONLY for the
// hardened 1-click path. Set explicitly by each generator before finalize;
// default 'manual' so no other path can accidentally inherit a stale value.
var _eobEntropyMode = 'manual';

async function eob_forgeSeed() {
    if (!_eobCanForge()) return;
    _eobEntropyMode = 'manual';   // manual Forge path — never shows the hybrid badge
    if (_eobForging) return;
    _eobForging = true;

    var forgeBtn = document.getElementById('eob-forge-btn');
    if (forgeBtn) { forgeBtn.disabled = true; forgeBtn.textContent = 'Generating...'; }

    try {
        var bip39 = window.BtcMath?.bip39;
        var wordlist = window.BtcMath?.wordlist;
        if (!bip39 || !wordlist) throw new Error('BIP-39 library not available');

        if (_eobWordsMode) {
            // Drawn words + coin flips, nothing mixed in: the entropy is the
            // words' 11-bit indices followed by the flips, and the last word
            // gets the checksum (SeedSigner's "Calc 12th/24th word").
            var st = _eobWordsState();
            var wordsEntropy = window.EntropySources.finalWordEntropy(st.words, _eobFlips.join(''), wordlist);
            var wordsCommitted = await _eobFinalizeEntropy(wordsEntropy);
            wordsEntropy.fill(0);
            if (!wordsCommitted) {
                if (forgeBtn) { forgeBtn.disabled = false; forgeBtn.textContent = 'Generate Master Seed'; }
                return;
            }
            if (eob_context === 'forge' && forgeBtn) {
                forgeBtn.textContent = 'Generate Seed';
                forgeBtn.disabled = true;
            }
            return;
        }

        if (_eobVerifiable) {
            // Verifiable dice: SHA-256 of the rolls and nothing else, so the
            // same rolls give the same words on SeedSigner and COLDCARD.
            var diceEntropy = await window.EntropySources.diceRollsToEntropy(_eobDiceRolls, _targetEntropyBits === 128 ? 12 : 24);
            var diceKey = _eobPreviewKey();
            var diceCommitted = await _eobFinalizeEntropy(diceEntropy);
            if (diceCommitted) { _eobPreviewWipe(); _eobPreviewDoneKey = diceKey; }
            if (!diceCommitted) {
                if (forgeBtn) { forgeBtn.disabled = false; forgeBtn.textContent = 'Generate Master Seed'; }
                return;
            }
            if (eob_context === 'forge' && forgeBtn) {
                forgeBtn.textContent = 'Generate Seed';
                forgeBtn.disabled = true;
            }
            return;
        }

        // ----------------------------------------------------------------
        // Mixed mode: never rely on one source alone.
        //
        // Hash the whole entropy pool (the user's contribution), then hash
        // that together with a fresh, health-checked 32-byte draw from the
        // device's random number generator (shared/entropy-harden.js):
        //
        //   entropy = SHA-256(label || device32 || SHA-256(pool))[0:len]
        //
        // If the user's pool is weak the generator saves them; if the
        // generator is weak the pool saves them. Hashing rather than XOR
        // means a faulty generator can't cancel out the user's input.
        // ----------------------------------------------------------------
        var Mix = window.SKEntropyMix;
        if (!Mix || !Mix.mixWithDeviceRandom) throw new Error('entropy mixer not loaded');
        var poolBytes = new TextEncoder().encode(_activeEntropyPool);
        var hashArray = new Uint8Array(await crypto.subtle.digest('SHA-256', poolBytes));
        poolBytes.fill(0);

        var entropyLength = _targetEntropyBits === 128 ? 16 : 32;
        // The same device draw the preview used, so the seed is the words shown.
        var entropy = await Mix.mixWithDeviceRandom(hashArray, entropyLength, _eobPreviewDevice ? { deviceBytes: _eobPreviewDevice } : undefined);
        hashArray.fill(0);

        // Hand the mixed entropy to the shared finalize path — the
        // SAME one the one-click easy button (eob_generateSecureSeed) uses,
        // so both produce the seed phrase + routing identically. See
        // _eobFinalizeEntropy for the mnemonic derivation, context routing,
        // and result display.
        var previewKey = _eobPreviewKey();
        var committed = await _eobFinalizeEntropy(entropy);
        if (committed) { _eobPreviewWipe(); _eobPreviewDoneKey = previewKey; }
        if (!committed) {
            // Onboarding disk-write verification failed — re-enable the
            // forge button so the user can retry.
            if (forgeBtn) { forgeBtn.disabled = false; forgeBtn.textContent = 'Generate Master Seed'; }
            return;
        }
        // Dashboard success: the pool was consumed. Empty it so the next
        // seed needs all-new input from the user; otherwise one more mouse
        // move would re-enable the button with the meter still full of
        // randomness this seed already used. The result stays on screen.
        if (eob_context === 'forge') {
            _eobResetCollection();
            if (forgeBtn) {
                forgeBtn.textContent = 'Generate Seed';
                forgeBtn.disabled = true;
            }
        }

    } catch (err) {
        showStatus('Entropy generation failed: ' + err.message, 'error');
        if (forgeBtn) { forgeBtn.disabled = false; forgeBtn.textContent = eob_context === 'onboarding' ? 'Generate Master Seed' : 'Generate Seed'; }
    } finally {
        _eobForging = false;
    }
}

// Empty the Mixed-mode pool and its counters after a seed is made from it,
// leaving the result and the chosen mode and word count alone.
function _eobResetCollection() {
    _eobPreviewWipe();
    _activeEntropyPool = '';
    _eobEstimatedBits = 0;
    _eobDiceCount = 0;
    _eobDiceRolls = [];
    _eobWiggleCount = 0;
    _eobMouseBits = 0;
    _eobCamCount = 0;
    _eobWiggleLastX = -1;
    _eobWiggleLastY = -1;
    if (_eobCamPrevLsbs) _eobCamPrevLsbs.fill(0);
    _eobCamPrevLsbs = null;
    _eobDeckCards = [];
    _eobCardRank = null;
    document.getElementById('eob-dice-display').textContent = '';
    document.getElementById('eob-dice-input').value = '';
    document.getElementById('eob-dice-count').textContent = '0';
    eob_renderDiceFairness();
    _eobRenderCards();
    document.getElementById('eob-wiggle-count').textContent = '0';
    var zone = document.getElementById('eob-wiggle-zone');
    if (zone) zone.textContent = 'Move cursor here';
    document.getElementById('eob-cam-count').textContent = '0';
    document.getElementById('eob-pool-raw').textContent = '\u2014';
    document.getElementById('eob-hash-display').textContent = '0000000000000000000000000000000000000000000000000000000000000000';
    eob_updateMeter();
}

// --- Forge Result Actions (dashboard mode only) ---
function eob_copyResult() {
    if (!_eobForgedMnemonic) return;
    navigator.clipboard.writeText(_eobForgedMnemonic).then(function() {
        showStatus('Seed words copied to clipboard.', 'success');
    }).catch(function() {
        showStatus('Copy failed — please select and copy manually.', 'error');
    });
}

// --- Save to the Seed Vault (dashboard mode only) ---
var _eobSvName = '';    // the name of the seed just saved to the Seed Vault

function _eobSvReset() {
    _eobSvName = '';
    var box = document.getElementById('eob-sv');
    if (!box) return;
    box.hidden = !(eob_context === 'forge' && typeof _svAvailable === 'function' && _svAvailable());
    document.getElementById('eob-sv-form').hidden = false;
    document.getElementById('eob-sv-name').value = '';
    document.getElementById('eob-sv-written').checked = false;
    document.getElementById('eob-sv-switch').hidden = true;
    _eobSvMsg('', '');
    eob_svUpdate();
}

function _eobSvMsg(text, kind) {
    var m = document.getElementById('eob-sv-msg');
    if (!m) return;
    m.textContent = text;
    m.className = 'eob-sv-msg' + (kind ? ' is-' + kind : '');
}

function eob_svUpdate() {
    var btn = document.getElementById('eob-sv-save');
    if (!btn) return;
    var name = (document.getElementById('eob-sv-name').value || '').trim();
    btn.disabled = !_eobForgedMnemonic || !name || !document.getElementById('eob-sv-written').checked;
}

async function eob_saveToVault() {
    var name = (document.getElementById('eob-sv-name').value || '').trim();
    if (!_eobForgedMnemonic || !name || !document.getElementById('eob-sv-written').checked) return;
    if (!_svAvailable()) { _eobSvMsg('The Seed Vault isn’t available here.', 'bad'); return; }
    var btn = document.getElementById('eob-sv-save');
    btn.disabled = true;
    var r;
    try {
        await _svLoad();
        r = await _svAddSeed(name, _eobForgedMnemonic);
    } catch (e) { r = { error: 'The Seed Vault wasn’t saved: ' + (e && e.message ? e.message : e) }; }
    if (r.error) { _eobSvMsg(r.error, 'bad'); eob_svUpdate(); return; }
    _eobSvName = name;
    document.getElementById('eob-sv-form').hidden = true;
    _eobSvMsg(name + ' (' + r.fp + ') is now in the Seed Vault. Switch to it from the Dashboard, or now:', 'ok');
    document.getElementById('eob-sv-switch').hidden = false;
}

// Switch to the seed just saved; the Entropy Generator is cleared, as the
// seed now lives in the Seed Vault.
function eob_svSwitch() {
    var name = _eobSvName;
    var i = _svList.findIndex(function (e) { return e.name === name; });
    if (!name || i < 0) { _eobSvMsg('That seed isn’t in the Seed Vault any more.', 'bad'); return; }
    eob_clearAll();
    sv_use(i);
}

// --- Context-aware cancel/back ---
function eob_cancel() {
    eob_cleanup();
    _eobHasWork = false;
    _eobForgedMnemonic = '';
    _activeEntropyPool = '';
    _eobClearWords();
    _eobResetCollection();   // dice, cards, mouse and camera input: seed material, so not kept
    // Always clear the full-screen wizard class — whether returning to
    // welcome (onboarding cancel) or dashboard (forge-in-progress cancel).
    document.body.classList.remove('onboarding-forge');
    if (eob_context === 'onboarding') {
        showState('state-welcome');
    } else {
        showState('state-dashboard');
    }
}

// --- Hardware cleanup (kills camera, detaches listeners) ---
function eob_cleanup() {
    _eobStopCamera();
    var zone = document.getElementById('eob-wiggle-zone');
    if (zone) {
        zone.onmousemove = null;
        zone.ontouchmove = null;
    }
}


