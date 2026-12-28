// ---- Restore from a COLDCARD backup (ccb_*) ----
// ======================================================================
// Welcome → I already have a backup → COLDCARD backup. Reads the
// backup.7z a COLDCARD's Backup System writes (window.ColdcardBackup,
// shared/coldcard-backup.js): the file is decrypted in memory with the 12
// words the COLDCARD showed (or a COLDCARD Q's typed password), checked,
// and shown before anything is saved. Restore writes the recovery words
// as the master seed (the same path as every other restore) and the
// multisig wallets the user keeps checked as saved wallets.
// Not yet imported (Part 2): Secure Notes and Seed Vault entries.
// ======================================================================
var _ccbBytes = null;        // the chosen file, in memory only
var _ccbFileName = '';
var _ccbEncrypted = true;
var _ccbBoxes = null;        // 12 word boxes for the backup password
var _ccbTyped = false;       // COLDCARD Q typed password instead of words
var _ccbSummary = null;      // ColdcardBackup.summarizeBackup result (holds the words)

function _skvDemoActive() { return !!(window.SKVDemo && window.SKVDemo.active); }

function showColdcardRecoveryPanel() {
    ['welcome-buttons', 'restore-panel', 'generate-panel', 'xor-recovery-panel', 'shamir-recovery-panel'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.style.display = 'none';
    });
    document.getElementById('coldcard-recovery-panel').style.display = 'block';
    clearStatus();
    ccb_reset();
    skui_revealPanel('coldcard-recovery-panel');
}

function hideColdcardRecoveryPanel() {
    ccb_reset();
    if (_ccbBoxes) { _ccbBoxes.destroy(); _ccbBoxes = null; }
    if (_ccbMode === 'import') { _ccbCloseImport(); return; }
    document.getElementById('coldcard-recovery-panel').style.display = 'none';
    document.getElementById('welcome-buttons').style.display = 'flex';
    clearStatus();
}

/* Forget the file, the password and what was read. */
function ccb_reset() {
    ccb_courierStop();
    if (_ccbBytes) _ccbBytes.fill(0);
    _ccbBytes = null; _ccbFileName = ''; _ccbEncrypted = true;
    if (_ccbSummary) _ccbSummary.mnemonic = '';
    _ccbSummary = null;
    var SF = window.ShareFlow;
    if (_ccbBoxes) _ccbBoxes.clear();
    else if (SF && SF.createWordBoxes) {
        _ccbBoxes = SF.createWordBoxes(document.getElementById('ccb-boxes'), { count: 12, wordlist: SF.wordlists.bip39, idPrefix: 'ccb', columns: 4 });
        _ccbBoxes.onChange(ccb_updateButton);
    }
    var typed = document.getElementById('ccb-typed');
    if (typed) typed.value = '';
    _ccbTyped = true; ccb_togglePasswordMode();   // back to the 12 words
    document.getElementById('ccb-file-info').hidden = true;
    document.getElementById('ccb-password-step').hidden = false;
    document.getElementById('ccb-review').hidden = true;
    document.getElementById('ccb-review').innerHTML = '';
    _ccbStatus('', '');
    ccb_updateButton();
}

function _ccbStatus(kind, text) {
    var el = document.getElementById('ccb-status');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text;
    el.style.color = kind === 'bad' ? 'var(--skb-danger)' : kind === 'ok' ? 'var(--skb-success, #34d399)' : 'var(--skb-text-muted)';
}

function ccb_togglePasswordMode() {
    _ccbTyped = !_ccbTyped;
    document.getElementById('ccb-words-wrap').hidden = _ccbTyped;
    document.getElementById('ccb-typed-wrap').hidden = !_ccbTyped;
    document.getElementById('ccb-mode-link').textContent = _ccbTyped
        ? 'Use the 12 words the COLDCARD showed instead'
        : 'I typed my own password on a COLDCARD Q';
    ccb_updateButton();
}

function _ccbPassword() {
    if (!_ccbEncrypted) return '';
    if (_ccbTyped) return document.getElementById('ccb-typed').value;
    var words = _ccbBoxes ? _ccbBoxes.getWords() : [];
    return words.every(Boolean) ? words.join(' ').toLowerCase() : '';
}

function ccb_updateButton() {
    var btn = document.getElementById('ccb-open-btn');
    if (btn) btn.disabled = !_ccbBytes || (_ccbEncrypted && !_ccbPassword().trim());
}

function ccb_fileChosen(event) {
    var file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    var CB = window.ColdcardBackup;
    if (CB && file.size > CB.MAX_FILE) {
        _ccbShowInfo('“' + file.name + '” is too large (' + Math.round(file.size / 1024) + ' KB) to be a COLDCARD backup.');
        return;
    }
    var reader = new FileReader();
    reader.onload = function (e) { _ccbLoadBytes(new Uint8Array(e.target.result), '“' + file.name + '”'); };
    reader.readAsArrayBuffer(file);
}

function _ccbShowInfo(text) {
    var info = document.getElementById('ccb-file-info');
    info.hidden = !text;
    info.textContent = text;
}

/* Take a backup from any source (file, USB, Courier): check it is a
   COLDCARD backup and keep it in memory for Open Backup. */
function _ccbLoadBytes(bytes, label) {
    var CB = window.ColdcardBackup;
    // Emptied, not just hidden: its choices belong to the previous backup.
    document.getElementById('ccb-review').hidden = true;
    document.getElementById('ccb-review').innerHTML = '';
    _ccbStatus('', '');
    if (_ccbSummary) { _ccbSummary.mnemonic = ''; _ccbSummary = null; }
    if (_ccbBytes) _ccbBytes.fill(0);
    _ccbBytes = null;
    if (!CB) { _ccbStatus('bad', 'The COLDCARD reader didn’t load. Restart SafeKeep and try again.'); return false; }
    try {
        if (bytes.length > CB.MAX_FILE) throw new Error('It is too large to be a COLDCARD backup.');
        if (CB.is7z(bytes)) {
            var p = CB.parseColdcard7z(bytes);
            _ccbEncrypted = true;
            _ccbShowInfo(label + ': a COLDCARD backup (' + p.name + ' inside, ' + p.unpackedSize + ' bytes). Enter its password below.');
        } else {
            var head = new TextDecoder().decode(bytes.subarray(0, 64));
            if (!/^# Coldcard backup file/.test(head)) throw new Error('This isn’t a COLDCARD backup file (backup.7z).');
            _ccbEncrypted = false;
            _ccbShowInfo(label + ': an unencrypted COLDCARD backup. No password is needed.');
        }
        _ccbBytes = bytes;
    } catch (err) {
        bytes.fill(0);
        _ccbShowInfo(label + ': ' + err.message);
    }
    document.getElementById('ccb-password-step').hidden = !_ccbEncrypted;
    ccb_updateButton();
    return !!_ccbBytes;
}

/* Over USB: the COLDCARD makes a fresh backup, shows its 12 words and
   sends the encrypted 7z across the cable (SafeKeepOS.coldcardBackup). */
var _ccbUsbBusy = false;
async function ccb_fromUsb() {
    var os = window.SafeKeepOS;
    if (_ccbUsbBusy) return;
    if (!os || typeof os.coldcardBackup !== 'function') {
        _ccbStatus('bad', 'Getting a backup over USB isn’t available here. Choose the backup file instead.');
        return;
    }
    ccb_courierStop();
    _ccbUsbBusy = true;
    var btn = document.getElementById('ccb-usb-btn');
    btn.disabled = true;
    btn.textContent = 'Waiting for the COLDCARD…';
    _ccbStatus('', 'Look at the COLDCARD: it shows a new 12-word password for this backup (not your recovery words). Write the words down, then confirm there. This page waits for you.');
    try {
        var r = await os.coldcardBackup();
        if (!r || !r.ok || !r.bytes) {
            _ccbStatus('bad', (r && r.error) || 'No backup came from the COLDCARD.');
            return;
        }
        if (_ccbLoadBytes(r.bytes, 'From the COLDCARD' + (r.xfp ? ' (' + r.xfp + ')' : ''))) {
            _ccbStatus('ok', 'Backup received over USB. Type the 12-word password the COLDCARD just showed, then press Open Backup.');
            try { document.getElementById('ccb-word-0').focus(); } catch (_) {}
        }
    } catch (e) {
        _ccbStatus('bad', 'USB backup failed: ' + (e && e.message ? e.message : String(e)));
    } finally {
        _ccbUsbBusy = false;
        btn.disabled = false;
        btn.textContent = 'Get It from the COLDCARD over USB';
    }
}

/* With the Courier: same collector as the other Courier receivers; the
   file stays in memory (never written to the Transfer Drive). */
var _ccbCourierScanner = null, _ccbCourier = null, _ccbCourierDone = false;
async function ccb_courierStart() {
    if (!window.jsQR || !window.QRParser || !window.QRParser.createCourierCollector) {
        _ccbStatus('bad', 'QR scanner library not available.');
        return;
    }
    ccb_courierStop();
    _ccbCourier = window.QRParser.createCourierCollector();
    _ccbCourierDone = false;
    document.getElementById('ccb-courier-btn').disabled = true;
    document.getElementById('ccb-courier-area').style.display = 'block';
    document.getElementById('ccb-courier-progress').style.width = '0%';
    document.getElementById('ccb-courier-status').textContent = 'Waiting for the Courier loop...';
    try {
        _ccbCourierScanner = SKScanner.create('ccb-courier-reader', ccb_courierStop);
        await _ccbCourierScanner.start({ fps: 15 }, function (text, binaryData) { _ccbCourierOnScan(text, binaryData); });
    } catch (err) {
        ccb_courierStop();
        _ccbStatus('bad', 'Camera failed: ' + (err && err.message ? err.message : err));
    }
}

function ccb_courierStop() {
    if (_ccbCourierScanner) { try { _ccbCourierScanner.stop(); } catch (_) {} _ccbCourierScanner = null; }
    _ccbCourier = null;
    var area = document.getElementById('ccb-courier-area');
    if (area) area.style.display = 'none';
    var btn = document.getElementById('ccb-courier-btn');
    if (btn) btn.disabled = false;
}

function _ccbCourierOnScan(text, binaryData) {
    if (_ccbCourierDone || !_ccbCourier) return;
    var parsed = window.QRParser.parseQRScan ? window.QRParser.parseQRScan(text, binaryData) : text;
    var frame = window.QRParser.parseCourierFrame(String(parsed || '').trim());
    var statusEl = document.getElementById('ccb-courier-status');
    if (!frame) {
        if (statusEl) statusEl.textContent = 'That QR code is not a Courier file loop. Choose File in the Courier Tool and send the backup .7z.';
        return;
    }
    var r = _ccbCourier.add(frame);
    document.getElementById('ccb-courier-progress').style.width = (r.total ? (r.received / r.total) * 100 : 0) + '%';
    if (statusEl) statusEl.textContent = 'Receiving “' + (r.filename || 'file') + '” — chunk ' + r.received + ' / ' + r.total +
        (r.status === 'bad-checksum' ? ' (a damaged chunk was skipped, keep scanning)' : '') +
        (r.status === 'new-file' ? ' (the sender changed its settings, so receiving starts over)' : '');
    if (!r.done) return;
    _ccbCourierDone = true;
    var name = String(r.filename || 'backup.7z');
    var bytes = r.bytes;
    ccb_courierStop();
    if (_ccbLoadBytes(bytes, 'Received with the Courier (“' + name + '”)')) _ccbStatus('ok', 'Backup received. Type its 12 words, then press Open Backup.');
}

async function ccb_open() {
    var CB = window.ColdcardBackup;
    if (!CB || !_ccbBytes) return;
    var pw = _ccbPassword();
    if (_ccbEncrypted && !pw.trim()) { _ccbStatus('bad', 'Enter all 12 words of the backup password first.'); return; }
    var btn = document.getElementById('ccb-open-btn');
    btn.disabled = true;
    _ccbStatus('', 'Opening the backup…');
    try {
        var bytes = _ccbBytes;
        var opened = await CB.openColdcardBackup(bytes, pw);
        var fields = CB.parseBackupText(opened.text);
        opened.text = '';
        if (_ccbBytes !== bytes) return;   // closed, or another file chosen, meanwhile
        document.getElementById('ccb-review').innerHTML = '';
        if (_ccbSummary) _ccbSummary.mnemonic = '';
        _ccbSummary = CB.summarizeBackup(fields);
        Object.keys(fields).forEach(function (k) { fields[k] = null; });
        var typed = document.getElementById('ccb-typed');
        if (typed) typed.value = '';
        _ccbStatus('ok', 'Backup opened. Check what’s in it below.');
        _ccbRenderReview();
    } catch (e) {
        _ccbStatus('bad', e && e.message ? e.message : String(e));
    } finally {
        ccb_updateButton();
    }
}

/* Save the ticked multisig wallets; returns a sentence for the status line. */
async function _ccbSaveMultisig(wallets) {
    if (!wallets.length) return '';
    await savedWallets_load();
    var list = _savedWallets.slice(), added = [], skipped = [];
    wallets.forEach(function (w) {
        var r = _savedWalletParse(w.descriptor);
        if (r.error) { skipped.push(w.name + ' (' + r.error + ')'); return; }
        var desc = w.descriptor + '#' + desc_checksum(w.descriptor);
        var body = _savedWalletBody(desc);
        if (list.some(function (x) { return _savedWalletBody(x.descriptor) === body; })) { skipped.push(w.name + ' (already saved)'); return; }
        var name = String(w.name).slice(0, 56) || 'COLDCARD multisig', n = 2;
        while (list.some(function (x) { return x.name.toLowerCase() === name.toLowerCase(); })) name = String(w.name).slice(0, 56) + ' (' + (n++) + ')';
        if (list.length >= 50) { skipped.push(w.name + ' (the vault holds up to 50 saved wallets)'); return; }
        list.push({ name: name, descriptor: desc, added: new Date().toISOString() });
        added.push(name);
    });
    if (added.length) {
        var res = await _savedWalletsStore(list);
        if (!res.saved) return ' The multisig wallets weren’t saved: ' + (res.error || 'unknown error') + '.';
    }
    return (added.length ? ' Saved ' + added.length + ' multisig wallet' + (added.length === 1 ? '' : 's') + ' in Output Descriptor.' : '') +
           (skipped.length ? ' Not saved: ' + skipped.join('; ') + '.' : '');
}

// The seed a restore will use: the backup's main wallet, or one of its
// Seed Vault entries (radio "ccb-seed-pick"). { mnemonic, fingerprint, label } or null.
function _ccbChosenSeed() {
    var s = _ccbSummary;
    if (!s) return null;
    var pick = document.querySelector('input[name="ccb-seed-pick"]:checked');
    var v = pick ? pick.value : 'main';
    if (v === 'main') return s.mnemonic && !s.problems.length ? { mnemonic: s.mnemonic, fingerprint: s.fingerprint, label: 'main wallet' } : null;
    var e = s.seedVaultItems[Number(v)];
    return e && e.kind === 'words' && e.mnemonic && !e.problem ? { mnemonic: e.mnemonic, fingerprint: e.fingerprint, label: e.label || 'Seed Vault entry' } : null;
}

/* The fingerprint multisig keys are matched against: the seed chosen for
   a restore, or in import mode the seed loaded in this vault. */
function _ccbMatchFp() {
    if (_ccbMode === 'import') {
        try { return String((window.SafeKeepOS && window.SafeKeepOS.getFingerprint && window.SafeKeepOS.getFingerprint()) || '').toUpperCase(); } catch (_) { return ''; }
    }
    var c = _ccbChosenSeed();
    return c ? c.fingerprint : '';
}

function _ccbRenderReview() {
    var s = _ccbSummary, box = document.getElementById('ccb-review');
    if (!s) return;
    var esc = _wrecEscape, h = [], imp = _ccbMode === 'import', eph = _isEphemeralBoot();
    var canStore = !eph;   // a Temporary Session keeps nothing
    var canKeepSeeds = canStore && typeof _svAvailable === 'function' && _svAvailable();

    // ---- The wallet in the backup ----
    var vaultWords = s.seedVaultItems.filter(function (e) { return e.kind === 'words' && !e.problem; });
    var opts = [], prevVal = null;
    if (imp) {
        h.push('<div class="ccb-box"><h4>Your seed stays as it is</h4><p>Importing adds the multisig wallets and Secure Notes you check below to this vault. ' +
            (s.fingerprint ? 'The backup&rsquo;s own wallet (' + esc(s.fingerprint) + ') isn&rsquo;t imported.' : 'The backup&rsquo;s own wallet isn&rsquo;t imported.') + '</p>' +
            s.problems.map(function (p) { return '<p style="color: var(--skb-warning, #f59e0b);">' + esc(p) + '</p>'; }).join('') + '</div>');
    } else if (s.problems.length) {
        h.push('<div class="ccb-box is-bad"><h4>The main wallet in this backup can’t be restored</h4>' +
            s.problems.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') + '</div>');
    } else if (s.passphraseWallet) {
        h.push('<div class="ccb-box is-warn"><h4>No recovery words for the main wallet</h4>' +
            '<p>A BIP-39 passphrase was in use when the COLDCARD made this backup, so it saved that passphrase wallet’s master key and not your recovery words. SafeKeep is built on recovery words: restore with <strong>Recovery words</strong> instead, then add the passphrase on the Dashboard' +
            (vaultWords.length ? ', or restore a Seed Vault entry below' : '') + '.</p></div>');
    }
    if (!imp) {
        if (s.mnemonic && !s.problems.length) {
            opts.push('<label class="ccb-wallet"><input type="radio" name="ccb-seed-pick" value="main" checked onchange="_ccbRenderReview()"><span><b>Main wallet</b><span>' +
                s.words + ' recovery words · fingerprint <strong>' + esc(s.fingerprint) + '</strong></span>' +
                (s.chain && s.chain !== 'BTC' ? '<span>This COLDCARD was set to ' + esc(s.chain) + ' (testnet). The words work the same; check the network in your wallet apps.</span>' : '') +
                s.notesForUser.map(function (n) { return '<span>' + esc(n) + '</span>'; }).join('') + '</span></label>');
        }
        s.seedVaultItems.forEach(function (e, i) {
            if (e.kind !== 'words' || e.problem) return;
            opts.push('<label class="ccb-wallet"><input type="radio" name="ccb-seed-pick" value="' + i + '"' + (!opts.length ? ' checked' : '') + ' onchange="_ccbRenderReview()"><span><b>Seed Vault: ' + esc(e.label || 'unnamed') + '</b><span>' +
                e.words + ' recovery words · fingerprint <strong>' + esc(e.fingerprint) + '</strong></span></span></label>');
        });
        // Keep the choice across redraws.
        var prev = document.querySelector('input[name="ccb-seed-pick"]:checked');
        prevVal = prev ? prev.value : null;
        if (opts.length) {
            h.push('<div class="ccb-box"><h4>' + (opts.length > 1 ? 'Which wallet to restore' : 'Wallet') + '</h4>' + opts.join('') +
                (s.firmware ? '<p>Made by COLDCARD firmware ' + esc(s.firmware) + '.</p>' : '') + '</div>');
        }
    }

    // ---- Multisig wallets ----
    var matchFp = null;
    if (s.multisig.length || s.multisigErrors.length) {
        h.push('<div class="ccb-box" id="ccb-ms-box"><h4>Multisig wallets (' + s.multisig.length + ')</h4>' +
            (canStore ? '<p>Wallets you check are saved in Output Descriptor, so the PSBT Signer checks transactions against them.</p>'
                      : '<p>A Temporary Session keeps nothing, so these aren’t saved.</p>') +
            s.multisig.map(function (w, i) {
                return '<label class="ccb-wallet">' + (canStore ? '<input type="checkbox" class="ccb-ms-pick" data-i="' + i + '" checked>' : '') +
                    '<span><b>' + esc(w.name) + '</b><span>' + w.M + '-of-' + w.N + ' · ' + esc(w.format.toUpperCase()) + (w.sorted ? '' : ' · keys in fixed order') + (w.testnet ? ' · testnet' : '') +
                    '</span><span class="ccb-ms-mine" data-i="' + i + '"></span></span></label>';
            }).join('') +
            s.multisigErrors.map(function (e) { return '<p style="color: var(--skb-danger);">' + esc(e) + '</p>'; }).join('') + '</div>');
    }

    // ---- Secure Notes & Passwords ----
    if (s.noteItems.length) {
        h.push('<div class="ccb-box"><h4>Secure Notes &amp; Passwords (' + s.noteItems.length + ')</h4>' +
            (canStore ? '<p>Ones you check are saved as notes in this vault (Notes). A password becomes a note holding its username, password and website.</p>'
                      : '<p>A Temporary Session keeps nothing, so these aren’t saved.</p>') +
            s.noteItems.map(function (n, i) {
                return '<label class="ccb-wallet">' + (canStore ? '<input type="checkbox" class="ccb-note-pick" data-i="' + i + '" checked>' : '') +
                    '<span><b>' + esc(n.title) + '</b><span>' + (n.kind === 'password' ? 'Password' + (n.site ? ' · ' + esc(n.site) : '') : 'Note') + (n.group ? ' · ' + esc(n.group) : '') + '</span></span></label>';
            }).join('') +
            (s.notesSkipped ? '<p>' + s.notesSkipped + ' entr' + (s.notesSkipped === 1 ? 'y' : 'ies') + ' couldn’t be read and will be left out.</p>' : '') + '</div>');
    }

    // ---- Seed Vault ----
    if (s.seedVaultItems.length) {
        h.push('<div class="ccb-box"><h4>Seed Vault (' + s.seedVaultItems.length + ')</h4>' +
            '<p>' + (imp ? '' : 'You can restore one of these instead of the main wallet (choose it above). ') +
                (canKeepSeeds ? 'Seeds you check are kept in this vault’s Seed Vault (Seed Management), so you can switch to them from the Dashboard.'
                    : (eph ? 'A Temporary Session keeps nothing, so these seeds aren’t kept.' : 'This flash drive is set not to keep seeds, so these seeds aren’t kept.')) +
                ' You can view their words here, to write them down or check them.</p>' +
            s.seedVaultItems.map(function (e, i) {
                var head = '<b>' + esc(e.label || 'Unnamed') + '</b><span>' + (e.kind === 'words' ? e.words + ' words · ' : '') + 'fingerprint ' + esc(e.fingerprint || '?') +
                    (e.origin ? ' · ' + esc(e.origin) : '') + '</span>';
                if (e.problem) return '<div class="ccb-wallet"><span>' + head + '<span style="color: var(--skb-warning, #f59e0b);">' + esc(e.problem) + '</span></span></div>';
                return '<div class="ccb-wallet">' + (canKeepSeeds && e.kind === 'words' && e.mnemonic ? '<input type="checkbox" class="ccb-sv-pick" data-i="' + i + '" checked aria-label="Keep in the Seed Vault">' : '') +
                    '<span style="flex: 1;">' + head +
                    '<span class="ccb-vault-words" id="ccb-vault-words-' + i + '" hidden></span></span>' +
                    '<button type="button" class="skb-btn" style="padding: 0.3rem 0.7rem; font-size: 0.78rem;" onclick="ccb_toggleVaultWords(' + i + ', this)">Show words</button></div>';
            }).join('') + '</div>');
    }

    if (imp) {
        h.push('<button type="button" class="skb-btn skb-btn--primary" id="ccb-import-btn" style="width: 100%;" onclick="ccb_importSelected()">Import Selected</button>');
    } else if (opts.length) {
        // Its label is set below, once the wallet choice is on the page.
        h.push('<button type="button" class="skb-btn skb-btn--primary" id="ccb-restore-btn" style="width: 100%;" onclick="ccb_restore()">Restore This Wallet</button>');
    }
    // Ticks survive a redraw (choosing another wallet redraws).
    var ticks = {};
    document.querySelectorAll('#ccb-review .ccb-ms-pick, #ccb-review .ccb-note-pick, #ccb-review .ccb-sv-pick').forEach(function (c) { ticks[c.className + c.dataset.i] = c.checked; });
    box.innerHTML = h.join('');
    if (prevVal !== null && prevVal !== undefined) {
        var again = document.querySelector('input[name="ccb-seed-pick"][value="' + prevVal + '"]');
        if (again) again.checked = true;
    }
    var rbtn = document.getElementById('ccb-restore-btn'), c2 = _ccbChosenSeed();
    if (rbtn) { rbtn.hidden = !c2; if (c2) rbtn.textContent = 'Restore This Wallet (' + c2.fingerprint + ')'; }
    document.querySelectorAll('#ccb-review .ccb-ms-pick, #ccb-review .ccb-note-pick, #ccb-review .ccb-sv-pick').forEach(function (c) { if ((c.className + c.dataset.i) in ticks) c.checked = ticks[c.className + c.dataset.i]; });
    // Which multisig key belongs to the seed being restored (or to this vault's seed).
    matchFp = _ccbMatchFp();
    document.querySelectorAll('#ccb-review .ccb-ms-mine').forEach(function (el) {
        var w = s.multisig[Number(el.dataset.i)];
        var k = matchFp ? w.keys.findIndex(function (x) { return x.fingerprint === matchFp; }) : -1;
        el.textContent = k >= 0 ? (imp ? 'Key ' + (k + 1) + ' is this vault’s seed (' + matchFp + ')' : 'Your key is key ' + (k + 1) + ' (' + matchFp + ')')
                                : (imp ? 'None of its keys is this vault’s seed' : 'None of its keys belongs to this seed');
    });
    box.hidden = false;
}

function ccb_toggleVaultWords(i, btn) {
    var el = document.getElementById('ccb-vault-words-' + i);
    var e = _ccbSummary && _ccbSummary.seedVaultItems[i];
    if (!el || !e || !e.mnemonic) return;
    if (el.hidden) {
        el.textContent = e.mnemonic.split(' ').map(function (w, k) { return (k + 1) + '. ' + w; }).join('   ');
        el.hidden = false; btn.textContent = 'Hide words';
    } else {
        el.textContent = ''; el.hidden = true; btn.textContent = 'Show words';
    }
}

function _ccbPicked(cls, list) {
    return Array.prototype.slice.call(document.querySelectorAll('#ccb-review .' + cls))
        .filter(function (c) { return c.checked; }).map(function (c) { return list[Number(c.dataset.i)]; });
}

/* A COLDCARD note or password as the HTML body of a SafeKeep note. */
function _ccbNoteBody(n) {
    var esc = _wrecEscape, rows = [];
    if (n.kind === 'password') {
        if (n.user) rows.push('<p><strong>Username:</strong> ' + esc(n.user) + '</p>');
        if (n.password) rows.push('<p><strong>Password:</strong> ' + esc(n.password) + '</p>');
        if (n.site) rows.push('<p><strong>Website:</strong> ' + esc(n.site) + '</p>');
    }
    if (n.misc) rows.push('<p>' + esc(n.misc).replace(/\r?\n/g, '<br>') + '</p>');
    if (n.group) rows.push('<p><em>Group: ' + esc(n.group) + '</em></p>');
    rows.push('<p><em>Imported from a COLDCARD backup.</em></p>');
    return rows.join('');
}

/* Save the ticked notes; a title already in use gets " (COLDCARD)", then a number. */
async function _ccbSaveNotes(notes) {
    var os = window.SafeKeepOS;
    if (!notes.length) return '';
    if (!os || typeof os.saveNote !== 'function') return ' The notes weren’t saved: notes aren’t available here.';
    var used = {};
    try { (await os.listNotes()).forEach(function (x) { used[String(x.title || '').toLowerCase()] = 1; }); } catch (_) {}
    var saved = 0, failed = [];
    for (var i = 0; i < notes.length; i++) {
        var n = notes[i], base = n.title.slice(0, 120), title = base, k = 2;
        if (used[title.toLowerCase()]) title = base + ' (COLDCARD)';
        while (used[title.toLowerCase()]) title = base + ' (COLDCARD ' + (k++) + ')';
        _ccbStatus('', 'Saving note ' + (i + 1) + ' of ' + notes.length + '…');
        try {
            var r = await os.saveNote(title, _ccbNoteBody(n));
            if (r && r.saved) { saved++; used[title.toLowerCase()] = 1; }
            else failed.push(n.title + (r && r.error ? ' (' + r.error + ')' : ''));
        } catch (e) { failed.push(n.title); }
    }
    return (saved ? ' Saved ' + saved + ' note' + (saved === 1 ? '' : 's') + ' in Notes.' : '') + (failed.length ? ' Not saved: ' + failed.join('; ') + '.' : '');
}

async function ccb_restore() {
    var s = _ccbSummary, chosen = _ccbChosenSeed();
    if (!s || !chosen) return;
    var btn = document.getElementById('ccb-restore-btn');
    try {
        if (btn) { btn.disabled = true; btn.textContent = 'Restoring...'; }
        var picks = _ccbPicked('ccb-ms-pick', s.multisig);
        var notes = _ccbPicked('ccb-note-pick', s.noteItems);
        // The seed being restored becomes the master seed: don't keep it twice.
        var svPicks = _ccbPicked('ccb-sv-pick', s.seedVaultItems).filter(function (e) { return e.mnemonic !== chosen.mnemonic; });
        // CIRCUIT BREAKER: ephemeral boot MUST NEVER call SafeKeepOS.
        var result = _isEphemeralBoot()
            ? await _ephemeralCommitSeed(chosen.mnemonic)
            : await window.SafeKeepOS.restoreMasterSeed(chosen.mnemonic);
        _showDiskVerification(result.diskVerified);
        if (result.diskVerified === false && !_SKB_DEV_MODE) {
            _ccbStatus('bad', 'Seed restored to RAM but disk write FAILED. Do not proceed until resolved.');
            showStatus('CRITICAL: Seed exists only in RAM — disk write failed. Write down your words immediately.', 'error');
            return;
        }
        var note = '';
        if (!_isEphemeralBoot()) {
            note += await _ccbSaveMultisig(picks);
            note += await _ccbSaveNotes(notes);
            note += await sv_addFromColdcard(svPicks);
        }
        hideColdcardRecoveryPanel();
        showStatus('Restored the COLDCARD backup’s ' + _wrecEscape(chosen.label) + '. Fingerprint: <strong>' + (result.fingerprint || '').toUpperCase() + '</strong>.' + _wrecEscape(note), 'success');
        transitionToDashboard(result);
    } catch (e) {
        _ccbStatus('bad', 'Restore failed: ' + (e && e.message ? e.message : String(e)));
    } finally {
        var c = _ccbChosenSeed();
        if (btn && c) { btn.disabled = false; btn.textContent = 'Restore This Wallet (' + c.fingerprint + ')'; }
    }
}

// ---- Import into this vault (Device Options) ----
// The same panel, moved into an overlay over the Dashboard in "import"
// mode: no seed is restored; ticked multisig wallets and notes are added.
var _ccbMode = 'restore';
var _ccbHome = null;

function _ccbApplyMode() {
    var imp = _ccbMode === 'import';
    document.getElementById('ccb-heading').textContent = imp ? 'Import from a COLDCARD Backup' : 'Restore from a COLDCARD Backup';
    document.getElementById('ccb-intro-restore').hidden = imp;
    document.getElementById('ccb-intro-import').hidden = !imp;
}

function ccb_openImport() {
    if (_isEphemeralBoot()) { showStatus('A Temporary Session keeps nothing, so there’s no vault to import into. Unlock your vault first.', 'error'); return; }
    var panel = document.getElementById('coldcard-recovery-panel');
    if (!panel || document.getElementById('ccb-import-overlay')) return;
    if (!_ccbHome) _ccbHome = { parent: panel.parentNode, next: panel.nextSibling };
    var ov = document.createElement('div');
    ov.id = 'ccb-import-overlay';
    ov.className = 'ccb-import-overlay';
    ov.appendChild(panel);
    document.body.appendChild(ov);
    _ccbMode = 'import';
    _ccbApplyMode();
    panel.style.display = 'block';
    ccb_reset();
    ov.scrollTop = 0;
}

function _ccbCloseImport() {
    var panel = document.getElementById('coldcard-recovery-panel');
    var ov = document.getElementById('ccb-import-overlay');
    if (panel && _ccbHome) _ccbHome.parent.insertBefore(panel, _ccbHome.next);
    if (ov) ov.remove();
    if (panel) panel.style.display = 'none';
    _ccbMode = 'restore';
    _ccbApplyMode();
}

async function ccb_importSelected() {
    var s = _ccbSummary;
    if (!s) return;
    var picks = _ccbPicked('ccb-ms-pick', s.multisig);
    var notes = _ccbPicked('ccb-note-pick', s.noteItems);
    var svPicks = _ccbPicked('ccb-sv-pick', s.seedVaultItems);
    if (!picks.length && !notes.length && !svPicks.length) { _ccbStatus('bad', 'Check at least one multisig wallet, note or seed to import.'); return; }
    var btn = document.getElementById('ccb-import-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Importing…'; }
    try {
        var msg = (await _ccbSaveMultisig(picks)) + (await _ccbSaveNotes(notes)) + (await sv_addFromColdcard(svPicks));
        hideColdcardRecoveryPanel();
        showStatus('COLDCARD backup imported.' + _wrecEscape(msg), 'success');
    } catch (e) {
        _ccbStatus('bad', 'Import failed: ' + (e && e.message ? e.message : String(e)));
        if (btn) { btn.disabled = false; btn.textContent = 'Import Selected'; }
    }
}


