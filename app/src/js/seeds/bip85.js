// ---- Tool 3: BIP-85 Child Seed (bip85_*) ----

var _bip85HasWork = false; // Tracks whether The Lineage has child seed results to preserve

function bip85_autoFillMasterSeed() {
    // If the tool already has generated child seed results, preserve state
    if (_bip85HasWork) return;

    // Use the session's passphrase, as Seed Management does. It was
    // confirmed when it was set, so it needs no second typing here.
    const pp = window.SeedSession?.getPassphrase?.() || window.SafeKeepOS?.getPassphrase?.() || '';
    const ppEl = document.getElementById('bip85-passphrase');
    if (ppEl) {
        ppEl.value = pp;
        if (pp) _ppFromLibrary['bip85-passphrase'] = pp;
        else delete _ppFromLibrary['bip85-passphrase'];
        document.getElementById('bip85-passphrase-confirm').value = '';
        desc_onPassphraseInput('bip85-passphrase');
    }

    const seed = window.SeedSession?.get()?.mnemonic;
    const grid = document.getElementById('bip85-master-grid');
    if (!grid) return;
    if (!seed) {
        grid.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; padding: 1rem; color: var(--skb-text-muted); font-size: 0.875rem;">No master seed loaded.</div>';
        // Reset accordion summary so the FP/last-word slots don't
        // show stale data from a previous session.
        if (typeof seedAccordionRefreshSummary === 'function') {
            seedAccordionRefreshSummary('bip85-master-accordion', '--------');
        }
        return;
    }
    const words = seed.trim().split(/\s+/);
    grid.innerHTML = '';
    words.forEach((word, i) => {
        const cell = document.createElement('div');
        cell.className = 'bip85-out-cell';
        cell.innerHTML = '<span class="bip85-out-num">' + (i + 1) + '.</span>' +
                         '<div class="bip85-out-word">' + word + '</div>';
        grid.appendChild(cell);
    });
    // Refresh the master-seed accordion's collapsed summary. We pass
    // SeedSession.fingerprint directly when available (cheap, sync) —
    // falls back to the async derivation helper if not.
    if (typeof seedAccordionRefreshSummary === 'function') {
        const sessionFp = window.SeedSession?.get?.()?.fingerprint;
        if (sessionFp) {
            seedAccordionRefreshSummary('bip85-master-accordion', sessionFp);
        } else if (typeof seedAccordionRefreshSummaryFromMnemonic === 'function') {
            seedAccordionRefreshSummaryFromMnemonic('bip85-master-accordion', seed);
        }
    }
}

/* The child length, index or passphrase changed: the child seed shown was
   made from the old ones, so take it away. */
function bip85_inputChanged() {
    if (_bip85HasWork) _bip85ForgetResult();
}

async function bip85_generate() {
    try {
        _bip85ForgetResult();
        // Read master seed from the grid cells
        const grid = document.getElementById('bip85-master-grid');
        const masterWords = grid ? Array.from(grid.querySelectorAll('.bip85-out-word')).map(el => el.textContent.trim()) : [];
        if (!_descPassphraseConfirmed('bip85-passphrase')) {
            showStatus('Type the passphrase a second time to confirm it.', 'error');
            document.getElementById('bip85-passphrase-confirm').focus();
            return;
        }
        const passphrase = document.getElementById('bip85-passphrase').value || '';
        const childLength = parseInt(document.getElementById('bip85-child-length').value);
        const indexText = document.getElementById('bip85-child-index').value.trim();
        if (!/^\d{1,10}$/.test(indexText) || Number(indexText) > 2147483647) {
            showStatus('Enter a child index: a whole number from 0 to 2147483647.', 'error');
            document.getElementById('bip85-child-index').focus();
            return;
        }
        const childIndex = Number(indexText);

        if (masterWords.length !== 12 && masterWords.length !== 24) {
            showStatus('Master seed must be 12 or 24 words.', 'error');
            return;
        }

        const bip39 = window.BtcMath?.bip39;
        const wordlist = window.BtcMath?.wordlist;
        const HDKey = window.BtcMath?.HDKey;
        if (!bip39 || !wordlist || !HDKey) throw new Error('BIP-39/HDKey libraries not available');

        // Validate master mnemonic
        if (!bip39.validateMnemonic(masterWords.join(' '), wordlist)) {
            showStatus('Invalid master mnemonic (bad checksum or unknown words).', 'error');
            return;
        }

        // BIP-85 derivation per spec: https://github.com/bitcoin/bips/blob/master/bip-0085.mediawiki
        // Step 1: Convert mnemonic → 64-byte seed (with optional passphrase)
        const seedBytes = await bip39.mnemonicToSeed(masterWords.join(' '), passphrase);

        // Step 2: Create master HD node from seed
        const masterNode = HDKey.fromMasterSeed(seedBytes);

        // Step 3: Derive child at fully-hardened BIP-85 path
        const bip85Path = `m/83696968'/39'/0'/${childLength}'/${childIndex}'`;
        const childNode = masterNode.derive(bip85Path);

        // Step 4 (CRITICAL): HMAC-SHA512 the derived private key
        //   Key:  ASCII "bip-entropy-from-k"
        //   Data: The 32-byte derived private key
        //   Result: 64-byte HMAC digest
        const hmacKeyData = new TextEncoder().encode('bip-entropy-from-k');
        const hmacKey = await crypto.subtle.importKey(
            'raw', hmacKeyData, { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']
        );
        const hmacResult = await crypto.subtle.sign('HMAC', hmacKey, childNode.privateKey);
        const hmacBytes = new Uint8Array(hmacResult);

        // Step 5: Slice first N bytes of the 64-byte HMAC output
        //   12-word = 16 bytes (128 bits), 24-word = 32 bytes (256 bits)
        const entropyLength = childLength === 12 ? 16 : 32;
        const childEntropy = hmacBytes.slice(0, entropyLength);

        // Step 6: Encode sliced entropy as BIP-39 mnemonic
        const childSeedPhrase = bip39.entropyToMnemonic(childEntropy, wordlist);
        if (!childSeedPhrase) throw new Error('BIP-85 derivation produced empty result.');

        // --- Compute parent fingerprint ---
        const parentFP = (masterNode.fingerprint >>> 0).toString(16).padStart(8, '0').toLowerCase();

        // --- Compute child fingerprint ---
        const childSeedBytes = await bip39.mnemonicToSeed(childSeedPhrase, '');
        const childRoot = HDKey.fromMasterSeed(childSeedBytes, { public: 0x0488b21e, private: 0x0488ade4 });
        const childFP = childRoot.fingerprint.toString(16).padStart(8, '0').toLowerCase();
        if (childSeedBytes instanceof Uint8Array) childSeedBytes.fill(0);

        // --- Checksum word (last word of parent mnemonic) ---
        const parentWords = masterWords;
        const checksumWord = parentWords[parentWords.length - 1] || '—';

        // --- Cache for print ---
        _bip85LastResult = {
            childMnemonic: childSeedPhrase,
            childFP: childFP,
            parentFP: parentFP,
            derivPath: bip85Path,
            childLength: childLength,
            childIndex: childIndex,
            checksum: checksumWord
        };

        // --- Display identity metadata ---
        document.getElementById('bip85-deriv-path').textContent = bip85Path;
        document.getElementById('bip85-parent-fp').textContent = parentFP;
        document.getElementById('bip85-child-fp').textContent = childFP;

        // Display result in numbered grid
        const resultWords = childSeedPhrase.trim().split(/\s+/);
        const resultGrid = document.getElementById('bip85-result-grid');
        resultGrid.innerHTML = '';
        resultWords.forEach((word, i) => {
            const cell = document.createElement('div');
            cell.className = 'bip85-out-cell';
            cell.innerHTML = '<span class="bip85-out-num">' + (i + 1) + '.</span>' +
                             '<div class="bip85-out-word">' + word + '</div>';
            resultGrid.appendChild(cell);
        });
        document.getElementById('bip85-output').style.display = 'block';
        _bip85HasWork = true;
        // Refresh the child-seed accordion's collapsed summary. childFP
        // was already computed above; pass it sync rather
        // than recomputing via the async helper.
        if (typeof seedAccordionRefreshSummary === 'function') {
            seedAccordionRefreshSummary('bip85-result-accordion', childFP);
        }

        // Render QR code of the child seed
        const qrCanvas = document.getElementById('bip85-qr');
        if (qrCanvas && window.QRCode) {
            try {
                await QRCode.toCanvas(qrCanvas, childSeedPhrase, {
                    width: 300, margin: 2,
                    color: { dark: '#000000', light: '#ffffff' }
                });
            } catch (_) { /* QR rendering is optional */ }
        }

        showStatus(`BIP-85 child seed (${childLength} words, index ${childIndex}) derived. Fingerprint: ${(childFP || '').toUpperCase()}`, 'success');
    } catch (e) {
        showStatus('BIP-85 failed: ' + e.message, 'error');
    }
}

// Cache last BIP-85 generation metadata for print
var _bip85LastResult = {
    childMnemonic: '',
    childFP: '',
    parentFP: '',
    derivPath: '',
    childLength: 0,
    childIndex: 0,
    checksum: ''
};

function bip85_copyResult() {
    const grid = document.getElementById('bip85-result-grid');
    if (!grid) return;
    const words = Array.from(grid.querySelectorAll('.bip85-out-word')).map(el => el.textContent);
    if (!words.length) return;
    navigator.clipboard.writeText(words.join(' ')).then(() => {
        showStatus('Child seed copied.', 'success');
    });
}

/**
 * Print the BIP-85 child seed backup with full provenance.
 */
function bip85_print() {
    var r = _bip85LastResult;
    if (!r.childMnemonic) { showStatus('Generate a child seed first.', 'error'); return; }

    // Fill print area
    document.getElementById('bip85-print-parent-fp').textContent = r.parentFP || '--------';
    document.getElementById('bip85-print-checksum').textContent = r.checksum || '--------';
    document.getElementById('bip85-print-path').textContent = r.derivPath || '—';
    document.getElementById('bip85-print-child-fp').textContent = r.childFP || '--------';

    // Fill word grid (numbered, monospace via .bip85-pd-word CSS)
    var words = r.childMnemonic.trim().split(/\s+/);
    var wordsHtml = '';
    words.forEach(function(w, i) {
        wordsHtml += '<span class="bip85-pd-word"><span class="bip85-pd-word-num">' + (i + 1) + '</span>' + w + '</span>';
    });
    document.getElementById('bip85-print-words').innerHTML = wordsHtml;
    document.getElementById('bip85-print-word-count').textContent = words.length;
    document.getElementById('bip85-print-date').textContent = new Date().toLocaleString();

    // Render QR for print
    var printArea = document.getElementById('bip85-print-area');
    var printQR = document.getElementById('bip85-print-qr');

    function doPrint() {
        if (printArea) printArea.style.display = 'block';
        document.body.classList.add('printing-bip85');

        function _doBip85Print() {
            // Dynamic PDF filename: "Child Seed Words - [Parent Fingerprint]".
            // Saved and restored around window.print() so the page title is
            // never left mutated after the dialog closes.
            var _origTitle = document.title;
            document.title = 'Child Seed Words - ' + (r.parentFP || '--------');
            window.print();
            setTimeout(function() {
                document.body.classList.remove('printing-bip85');
                if (printArea) printArea.style.display = 'none';
                document.title = _origTitle;
            }, 500);
        }

        if (window.vaultTransferDriveHandle) {
            _doBip85Print();
        } else {
            _skbPrintInterstitial(_doBip85Print);
        }
    }

    if (printQR && window.QRCode) {
        try {
            QRCode.toCanvas(printQR, r.childMnemonic, {
                width: 250, margin: 2,
                color: { dark: '#000000', light: '#ffffff' }
            }).then(doPrint);
        } catch (_) {
            doPrint();
        }
    } else {
        doPrint();
    }
}

/* The child seed sheet, for a USB printer (usbp_*). */
function bip85_printUsb() {
    var r = _bip85LastResult;
    if (!r || !r.childMnemonic) { showStatus('Generate a child seed first.', 'error'); return; }
    var words = r.childMnemonic.trim().split(/\s+/);
    usbp_open({
        name: 'BIP-85 child seed',
        holds: 'your child seed words',
        build: function () {
            var S = window.UsbSheet.createSheet({ title: 'SafeKeep Cold Storage Backup', subtitle: 'BIP-85 child seed',
                                                   footer: 'SafeKeep Cold Storage Backup  -  ' + words.length + ' words  -  ' + new Date().toLocaleString() });
            S.section('Parent identity', function () {
                S.pairs([['Master fingerprint', r.parentFP || '--------'], ['Checksum word', r.checksum || '--------']]);
                S.text('Derivation path: ' + (r.derivPath || '-') + ' - this child seed regenerates from the parent seed using this exact path.', { pt: 7.5 });
            });
            S.section('Child fingerprint', function () {
                S.text(r.childFP || '--------', { pt: 12, bold: true });
                S.text('Verify this fingerprint matches your wallet software after import.', { pt: 7.5 });
            });
            S.section('Child seed phrase', function () { S.words(words); });
            S.qr(r.childMnemonic, { size: 45, caption: 'Child seed phrase QR' });
            return S.build();
        }
    });
}

