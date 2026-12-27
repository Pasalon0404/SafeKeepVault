(function _SKB_DevModeWrapper() {
    'use strict';

    // -----------------------------------------------------------
    // 1. DETECTION — hard gate on localhost + http(s)
    // -----------------------------------------------------------
    var isLocalHost = false;
    try {
        var proto = (window.location && window.location.protocol) || '';
        var host  = (window.location && window.location.hostname) || '';
        isLocalHost =
            (proto === 'http:' || proto === 'https:') &&
            (host === 'localhost' || host === '127.0.0.1' ||
             host === '0.0.0.0'   || host === '::1');
    } catch (e) { isLocalHost = false; }

    // The demo file (SafeKeep-Demo-vX.YY.html, opened from disk) runs this
    // same mock. Its build sets the SKV_DEMO marker to 'file' in <head>; the
    // release build strips this whole block (build-offline.mjs), so the
    // marker can't revive it there.
    var isDemo = false;
    try {
        isDemo = window.SKV_DEMO === 'file' && window.location.protocol === 'file:';
    } catch (e) { isDemo = false; }

    if (!isLocalHost && !isDemo) {
        // PRODUCTION PATH — file:// kiosk on the USB drive.
        // The whole wrapper is a no-op. No mock, no banner, no
        // window.SafeKeepOS override, no console spam.
        window._SKB_DEV_MODE = false;
        return;
    }

    // -----------------------------------------------------------
    // 2. DEV MODE ACTIVE — publish flags, parse URL params
    // -----------------------------------------------------------
    window._SKB_DEV_MODE = true;

    var params = null;
    try { params = new URLSearchParams(window.location.search); } catch (e) { params = null; }
    // The demo file starts like a new flash drive: create or restore a seed.
    // It ignores ?devMode= (seeded would load the public test seed).
    var devMode = 'normal';
    if (params && !isDemo) {
        var raw = (params.get('devMode') || '').toLowerCase();
        var ALLOWED = { normal: 1, seeded: 1, ephemeral: 1, amnesia: 1, seedfree: 1 };
        if (ALLOWED[raw]) devMode = raw;
    }
    window._SKB_DEV_URL_MODE = devMode;

    // Translate ?devMode=ephemeral into the hash form that
    // _ephemeralUrlHashTrigger() (line ~10416) already understands.
    // Must happen at parse time so the IIFE sees the hash.
    if (devMode === 'ephemeral' && window.location.hash !== '#ephemeral=true') {
        try {
            history.replaceState(
                null, '',
                window.location.pathname + window.location.search + '#ephemeral=true'
            );
        } catch (e) { window.location.hash = '#ephemeral=true'; }
    }

    // -----------------------------------------------------------
    // 3. MOCK SAFEKEEPOS — full API surface, realistic shapes
    // -----------------------------------------------------------
    // Well-known BIP-39 test vector — OK for dev because it is the
    // single most famous publicly-leaked mnemonic in existence. Any
    // wallet shown this mnemonic will be empty. Dev server only: the dev
    // drawer's seed button and ?devMode=seeded, neither of which the demo
    // file has.
    var DUMMY_MN_24 = 'abandon abandon abandon abandon abandon abandon ' +
                      'abandon abandon abandon abandon abandon abandon ' +
                      'abandon abandon abandon abandon abandon abandon ' +
                      'abandon abandon abandon abandon abandon art';
    var DUMMY_FP    = '5436d724';  // real master fingerprint of DUMMY_MN_24 (73c5da0a is the 12-word vector's)

    var _passphrase      = '';
    var _fingerprint     = (devMode === 'seeded') ? DUMMY_FP : null;
    var _currentSeed     = (devMode === 'seeded')
        ? { mnemonic: DUMMY_MN_24, fingerprint: DUMMY_FP, wordCount: 24 }
        : null;
    var _passphraseStore = {};  // slug -> { nickname, passphrase }
    var _notesStore      = {};  // slug -> { title, content, updatedAt }

    function _slugify(s) {
        return String(s).toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || ('entry-' + Date.now().toString(36));
    }

    // ------------------------------------------------------------------
    //  Dev fingerprints — REAL derivations, not stubs.
    //
    //  Background: this mock used to emit a djb2 hash as the "fingerprint"
    //  for any newly-generated/restored seed. That broke dev parity in two
    //  ways:
    //    1. The dashboard fingerprint badge showed garbage.
    //    2. The PSBT signer's fingerprint reconciliation pass (which
    //       compares my derived fingerprint against PSBT bip32Derivation
    //       entries) silently failed for any PSBT created against a real
    //       wallet — the user had to tick "Force Sign" to get past it.
    //
    //  Production uses two DISTINCT fingerprints (see shared/boot.js):
    //    • BIP-32 master fingerprint (from HDKey.fromMasterSeed) — the one
    //      that wallets, PSBTs, and descriptors compare against.
    //    • Vault fingerprint (SHA-256(mnemonic), truncated 8 hex) — a
    //      UI-only label for matching XOR shards back to a master seed.
    //  The mock used to use ONE djb2 hash for both, which is wrong.
    //
    //  These helpers do the real derivations using window.BtcMath, which
    //  is loaded by signer.js (Vite-bundled, available in dev). If BtcMath
    //  hasn't loaded yet at the moment of call (e.g. very-early bootstrap
    //  paths), we fall back to the legacy djb2 stub so we never throw —
    //  the dashboard still renders, the PSBT signer just sees a stub fp
    //  and the user gets the same Force-Sign workaround they had before.
    //
    //  Async: callers (mockOS.generateMasterSeed / restoreMasterSeed /
    //  vaultFingerprint) are already async, so awaiting these is free.
    // ------------------------------------------------------------------
    function _devFpStub(mnemonic) {
        // Last-resort fallback if BtcMath isn't loaded yet. Only used when
        // the real derivation path is unreachable — keeps the mock alive
        // rather than throwing during very early bootstrap.
        var h = 5381, s = String(mnemonic);
        for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
        var hex = (h >>> 0).toString(16);
        while (hex.length < 8) hex = '0' + hex;
        return hex;
    }

    async function _devMasterFp(mnemonic) {
        // BIP-32 master fingerprint — the one PSBT bip32Derivation entries
        // compare against. Mirrors shared/boot.js:_computeFingerprint.
        try {
            var btc = window.BtcMath;
            if (!btc || !btc.bip39 || !btc.HDKey) return _devFpStub(mnemonic);
            var seed = await btc.bip39.mnemonicToSeed(String(mnemonic || ''));
            var master = btc.HDKey.fromMasterSeed(seed);
            if (seed instanceof Uint8Array) seed.fill(0);
            return (master.fingerprint >>> 0).toString(16).toUpperCase().padStart(8, '0').toLowerCase();
        } catch (e) {
            console.warn('[DEV MOCK] _devMasterFp fallback to stub:', e && e.message);
            return _devFpStub(mnemonic);
        }
    }

    async function _devVaultFp(mnemonic) {
        // Vault fingerprint — SHA-256(mnemonic) truncated to 8 hex.
        // Mirrors shared/boot.js:vaultFingerprint exactly. Used by The
        // Shard / XOR tools to tag shards back to their master seed.
        try {
            if (!mnemonic || typeof mnemonic !== 'string') return '';
            var normalized = mnemonic.normalize('NFKD').toLowerCase().trim().split(/\s+/).join(' ');
            var bytes = new TextEncoder().encode(normalized);
            var digest = await crypto.subtle.digest('SHA-256', bytes);
            var hex = Array.from(new Uint8Array(digest))
                .map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
            return hex.slice(0, 8).toLowerCase();
        } catch (e) {
            console.warn('[DEV MOCK] _devVaultFp fallback to stub:', e && e.message);
            return _devFpStub(mnemonic);
        }
    }

    // ------------------------------------------------------------------
    //  SeedSession bridge — wire the mock's seed into the shared
    //  sessionStorage-backed cross-tool seed channel, the same way
    //  shared/boot.js does in production. Without this, the PSBT signer
    //  (and every other tool that calls SeedSession.get()) sees an
    //  empty session in dev and refuses to operate.
    //
    //  This is the actual fix for "dev cannot complete real PSBT signing"
    //  — the crypto path was never broken, the seed just wasn't reaching
    //  the place the signer reads from. SeedSession itself uses
    //  sessionStorage, which is RAM-only and tab-scoped — exactly the
    //  same security boundary the production live-USB relies on.
    // ------------------------------------------------------------------
    function _devSeedSessionSet(seedData) {
        try {
            if (!seedData || !seedData.mnemonic) return;
            if (window.SeedSession && typeof window.SeedSession.set === 'function') {
                window.SeedSession.set({
                    type: 'seed',
                    mnemonic: seedData.mnemonic,
                    fingerprint: seedData.fingerprint || '',
                    label: seedData.label || 'Master Seed',
                    keyFormat: 'slip132',
                    addressType: '84',
                    wordCount: seedData.wordCount || seedData.mnemonic.trim().split(/\s+/).length,
                    default: true
                });
            }
        } catch (e) {
            console.warn('[DEV MOCK] SeedSession.set failed:', e && e.message);
        }
    }

    function _devSeedSessionClear() {
        try {
            if (window.SeedSession && typeof window.SeedSession.clear === 'function') {
                window.SeedSession.clear();
            }
            if (window.SeedSession && typeof window.SeedSession.clearPassphrase === 'function') {
                window.SeedSession.clearPassphrase();
            }
        } catch (e) {
            console.warn('[DEV MOCK] SeedSession.clear failed:', e && e.message);
        }
    }

    function _sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

    var _devCcPairing = null;   // dev-mock Coldcard pairing (in memory)
    async function _devMockXpub(mnemonic, deriv) {
        if (["m/48'/0'/0'/0'", "m/48'/0'/0'/1'", "m/48'/0'/0'/2'"].indexOf(deriv) < 0) {
            return { ok: false, status: 'bad_request', error: '[DEV MOCK] Only the BIP-48 multisig paths can be read.' };
        }
        var B = window.BtcMath;
        var root = B.HDKey.fromMasterSeed(await B.bip39.mnemonicToSeed(mnemonic, ''));
        return { ok: true, status: 'xpub', deriv: deriv, xfp: root.fingerprint.toString(16).padStart(8, '0').toUpperCase(),
                 xpub: root.derive(deriv).publicExtendedKey };
    }
    var _devSavedWallets = [];  // dev-mock saved wallets (in memory)
    var _devLastBackup = null;  // dev-mock "last backup" record (in memory)
    var _devBackupChanges = null;  // dev-mock changes since that backup
    var _devReceiveIndex = {};  // dev-mock receive positions (in memory)
    var _devSigHistory = [];    // dev-mock signature history (in memory)
    var _devKeepSeed = (devMode !== 'seedfree');  // dev-mock Seed storage setting
    var _devSeedVault = [];     // dev-mock Seed Vault (in memory)
    var _devTzPairing = null;   // dev-mock Trezor pairing (in memory)
    var _devTzUnlocked = false; // dev-mock Trezor: PIN already entered?
    var _devTzPinShown = false; // dev-mock Trezor: grid showing (reset by detect, like the real one)
    var mockOS = {
        _isMock: true,
        _mockLabel: 'SafeKeepOS mock v1 — Live Server dev bridge',

        // --- Core boot / seed lifecycle ---
        boot: async function (password) {
            await _sleep(120);
            if (devMode === 'seeded') {
                // Simulate a populated vault. In ?devMode=seeded the
                // boot-entry fast-path handler hands us straight to the
                // dashboard; unlock-overlay users can also pass any
                // password and we accept it. 'dashboard' is what
                // shared/boot.js returns for a loaded seed and what
                // onBootComplete checks for; anything else shows the
                // welcome screen, which on a slow phone landed after the
                // seeded dashboard and replaced it.
                return { state: 'dashboard', seed: _currentSeed };
            }
            // Empty-vault welcome flow.
            return { state: 'welcome', seed: null };
        },

        generateMasterSeed: async function (strength) {
            // A real new seed, made as shared/boot.js makes it on the flash
            // drive: the hardened, health-checked draw, or nothing. (It used
            // to return the public abandon test seeds; the demo file runs
            // this mock.)
            var btc = window.BtcMath;
            if (!btc || !btc.bip39 || !btc.wordlist) throw new Error('BtcMath library not loaded.');
            if (typeof window.generateHardenedEntropy !== 'function') throw new Error('Seed generation stopped: the checked random number source (entropy-harden.js) is not loaded. Rebuild the app.');
            var bytes = await window.generateHardenedEntropy((strength || 256) / 8);
            var mn = btc.bip39.entropyToMnemonic(bytes, btc.wordlist);
            bytes.fill(0);
            var fp = await _devMasterFp(mn);   // REAL BIP-32 fp, not djb2
            var wc = mn.split(/\s+/).length;
            _fingerprint = fp;
            _currentSeed = { mnemonic: mn, fingerprint: fp, wordCount: wc };
            // Bridge into SeedSession so the PSBT signer + every other
            // tool can read the seed via window.SeedSession.get(). This
            // is the parity fix — the production flow in
            // shared/boot.js:generateMasterSeed does the same write.
            _devSeedSessionSet({ mnemonic: mn, fingerprint: fp, wordCount: wc });
            await _sleep(400);
            _devAnnounce('generateMasterSeed → ' + fp + ' (dev mock, real fp)');
            return { mnemonic: mn, fingerprint: fp, wordCount: wc, diskVerified: true, ramOnly: !_devKeepSeed };
        },

        restoreMasterSeed: async function (mnemonic) {
            var mn = String(mnemonic || '').trim();
            var fp = await _devMasterFp(mn);   // REAL BIP-32 fp, not djb2
            var wc = mn ? mn.split(/\s+/).length : 0;
            _fingerprint = fp;
            _currentSeed = { mnemonic: mn, fingerprint: fp, wordCount: wc };
            // Bridge into SeedSession (mirrors shared/boot.js).
            _devSeedSessionSet({ mnemonic: mn, fingerprint: fp, wordCount: wc });
            await _sleep(300);
            _devAnnounce('restoreMasterSeed → ' + fp + ' (dev mock, real fp)');
            return { mnemonic: mn, fingerprint: fp, wordCount: wc, diskVerified: true, ramOnly: !_devKeepSeed };
        },

        factoryReset: async function () {
            _fingerprint     = null;
            _currentSeed     = null;
            _passphrase      = '';
            _passphraseStore = {};
            _notesStore      = {};
            // Clear SeedSession so a subsequent navigation to PSBT
            // signer / Shamir / etc. doesn't see a stale seed from the
            // pre-reset session. Production parity: shared/boot.js's
            // factoryReset clears SeedSession too.
            _devSeedSessionClear();
            await _sleep(300);
            _devAnnounce('factoryReset complete (dev mock)');
            return { state: 'welcome' };
        },

        // --- State getters ---
        getState:      function () { return _currentSeed ? 'loaded' : 'welcome'; },
        getFingerprint:function () { return _fingerprint; },
        isBootDrive:   function () { return false; },

        // --- Passphrase session state ---
        setPassphrase:  function (v) { _passphrase = v || ''; },
        getPassphrase:  function () { return _passphrase; },
        clearPassphrase:function () { _passphrase = ''; },

        vaultFingerprint: async function (mn) {
            // SHA-256(mnemonic) truncated to 8 hex — matches
            // shared/boot.js exactly. This is DISTINCT from the BIP-32
            // master fingerprint (above) and is used by The Shard to tag
            // XOR shards back to their master seed. The mock used to
            // return djb2 here, which is wrong on two counts: it didn't
            // match production, and it conflated the two fingerprint
            // namespaces (bip32 vs vault).
            return await _devVaultFp(mn);
        },

        // --- Watchdog ---
        getMounts: function () { return []; },  // no rogue block devices on the Mac

        // --- Power actions (INTERCEPTED — do NOT attempt poweroff) ---
        powerOff: function () {
            console.log('[DEV MOCK] powerOff() intercepted — no-op on dev host.');
            _devAnnounce('Power Off intercepted (would exec `sudo poweroff`)');
        },
        restart: function () {
            console.log('[DEV MOCK] restart() intercepted — no-op on dev host.');
            _devAnnounce('Restart intercepted (would exec `sudo reboot`)');
        },
        lock: function () {
            console.log('[DEV MOCK] lock() intercepted — no-op on dev host.');
            _devAnnounce('True Lock intercepted (would evict LUKS keys + restart session)');
        },
        changeMasterPassphrase: function () {
            console.log('[DEV MOCK] changeMasterPassphrase() intercepted — no-op on dev host.');
            _devAnnounce('Change Master Passphrase intercepted (would lock, then run change-passphrase)');
            return Promise.resolve(false);
        },
        getPassphraseRating: function () { return Promise.resolve(null); },
        manageSecurityKeys: function () {
            console.log('[DEV MOCK] manageSecurityKeys() intercepted — no-op on dev host.');
            _devAnnounce('Security Keys intercepted (would lock, then run manage-security-key)');
            return Promise.resolve(false);
        },
        getUnlockMethods: function () { return Promise.resolve(window._devUnlockMethods || null); },

        // --- Screen brightness (Brightness Watcher) ---
        setBrightness: function (pct) {
            window._devBrightness = Math.max(30, Math.min(100, Math.round(pct)));
            return true;
        },
        stepBrightness: function (dir) {
            _devAnnounce('Backlight ' + (dir > 0 ? 'up' : 'down') + ' (mock)');
            return true;
        },
        lightboxBacklight: function (on) {
            window._devLightboxBacklight = !!on;
            return true;
        },

        // --- Printing a SeedQR (Print Watcher) ---
        // A pretend USB printer; the last page asked for is kept for checking.
        printDetect: function () {
            return Promise.resolve({ ok: true, status: 'detected', printers: window._devNoPrinter ? [] : [{ name: 'Samsung M2070 Series (mock)', pcl: true }] });
        },
        printPage: function (sheet) {
            window._devLastSheet = JSON.parse(JSON.stringify(sheet));
            _devAnnounce('Printed ' + sheet.pages.length + ' page(s) (mock)');
            return new Promise(function (r) { setTimeout(function () { r({ ok: true, status: 'printed', printer: 'Samsung M2070 Series (mock)', pcl: true, pages: sheet.pages.length }); }, 300); });
        },
        printSeedQR: function (opts) {
            window._devLastPrint = { rows: opts.modules.length, sizeMm: opts.sizeMm, fingerprint: opts.fingerprint, cutBox: !!opts.cutBox, boxMarginMm: opts.boxMarginMm };
            _devAnnounce('Printed ' + opts.sizeMm + ' mm (mock)');
            return new Promise(function (r) { setTimeout(function () { r({ ok: true, status: 'printed', printer: 'Samsung M2070 Series (mock)', pcl: true, size_mm: opts.sizeMm, box_mm: opts.cutBox ? 99.9 : null }); }, 400); });
        },

        // --- Display Sleep bridge (task #198) ---
        // Real backend (shared/boot.js on the live USB) translates this
        // into `xset dpms 0 0 <seconds>`. Dev mock just logs so we can
        // verify the bridge fires at the right moments.
        setDisplaySleep: function (seconds) {
            console.log('[DEV MOCK] setDisplaySleep(' + seconds + ') intercepted — would exec `xset dpms 0 0 ' + seconds + '`.');
            _devAnnounce('Display Sleep set to ' + seconds + 's (mock)');
        },

        // The slug saved under exactly this name, or '' (shared/boot.js).
        findSavedName: async function (kind, name) {
            var store = kind === 'note' ? _notesStore : _passphraseStore, key = kind === 'note' ? 'title' : 'nickname';
            return Object.keys(store).find(function (s) { return String(store[s][key]).trim() === String(name).trim(); }) || '';
        },

        // --- The Cipher (passphrase archive) ---
        listPassphrases: async function () {
            var out = [];
            for (var slug in _passphraseStore) if (_passphraseStore.hasOwnProperty(slug)) {
                out.push({
                    slug: slug,
                    nickname: _passphraseStore[slug].nickname,
                    masked: '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022'
                });
            }
            return out;
        },
        loadPassphrase: async function (slug) {
            var e = _passphraseStore[slug];
            return e ? { found: true, nickname: e.nickname, passphrase: e.passphrase }
                     : { found: false };
        },
        savePassphrase: async function (nickname, passphrase) {
            var slug = (await mockOS.findSavedName('passphrase', nickname)) || _slugify(nickname) + '-' + Date.now().toString(36);
            _passphraseStore[slug] = { nickname: nickname, passphrase: passphrase };
            return { saved: true, slug: slug };
        },
        deletePassphrase: async function (slug) {
            delete _passphraseStore[slug];
            return { deleted: true };
        },

        // --- Saved wallets (in memory for this page) ---
        loadSavedWallets: async function () {
            return _devSavedWallets.map(function (w) { return { name: w.name, descriptor: w.descriptor, added: w.added }; });
        },
        saveSavedWallets: async function (list) {
            await _sleep(80);
            _devSavedWallets = (list || []).map(function (w) { return { name: w.name, descriptor: w.descriptor, added: w.added || '' }; });
            return { saved: true };
        },

        // --- The Codex (notes) ---
        listNotes: async function () {
            var out = [];
            for (var slug in _notesStore) if (_notesStore.hasOwnProperty(slug)) {
                out.push({
                    slug: slug,
                    title: _notesStore[slug].title,
                    updatedAt: _notesStore[slug].updatedAt
                });
            }
            return out;
        },
        loadNote: async function (slug) {
            var n = _notesStore[slug];
            return n ? { found: true, title: n.title, content: n.content }
                     : { found: false };
        },
        saveNote: async function (title, content) {
            var slug = (await mockOS.findSavedName('note', title)) || _slugify(title) + '-' + Date.now().toString(36);
            _notesStore[slug] = { title: title, content: content, updatedAt: Date.now() };
            return { saved: true, slug: slug };
        },
        deleteNote: async function (slug) {
            delete _notesStore[slug];
            return { deleted: true };
        },

        // --- The Reliquary / The Archive / The Courier ---
        createReliquary: async function (selections) {
            console.log('[DEV MOCK] createReliquary() → simulated success');
            _devLastBackup = { date: new Date().toISOString(), filename: 'Safekeep_backup_' + new Date().toISOString().slice(0, 10) + '.7z', items: Array.isArray(selections) ? selections.slice() : [] };
            _devBackupChanges = { tracked: true, changed: false, items: {} };
            return { success: true, path: '/tmp/dev-mock-reliquary.7z' };
        },
        loadLastBackup: async function () { return _devLastBackup; },
        loadBackupChanges: async function () { return _devBackupChanges; },
        isSeedKept: function () { return _devKeepSeed; },

        // --- Seed Vault (in memory) ---
        seedVaultAvailable: function () { return _devKeepSeed && !(typeof _isEphemeralBoot === 'function' && _isEphemeralBoot()); },
        loadSeedVault: async function () {
            if (!mockOS.seedVaultAvailable()) return [];
            return _devSeedVault.map(function (e) { return Object.assign({}, e); });
        },
        saveSeedVault: async function (list) {
            if (!mockOS.seedVaultAvailable()) return { saved: false, error: 'This session can’t keep seeds (dev mock).' };
            if (!Array.isArray(list) || list.length > 20) return { saved: false, error: 'The seed list is invalid.' };
            _devSeedVault = list.map(function (e) { return { name: e.name, mnemonic: e.mnemonic, fingerprint: String(e.fingerprint).toUpperCase(), added: e.added || '' }; });
            await _sleep(150);
            return { saved: true };
        },
        reloadMasterSeed: async function () {
            if (!_currentSeed) return null;
            _devSeedSessionSet({ mnemonic: _currentSeed.mnemonic, fingerprint: _currentSeed.fingerprint, wordCount: _currentSeed.wordCount });
            return Object.assign({}, _currentSeed);
        },
        setKeepSeed: async function (keep, mnemonic) {
            if (keep === true && !mnemonic) return { ok: false, error: 'Load your seed first.' };
            await _sleep(600);
            _devKeepSeed = keep === true;
            _devAnnounce('setKeepSeed → ' + _devKeepSeed + ' (dev mock)');
            return { ok: true };
        },
        loadReceiveIndex: async function () { return Object.assign({}, _devReceiveIndex); },
        saveReceiveIndex: async function (m) { _devReceiveIndex = Object.assign({}, m || {}); return { saved: true }; },
        loadSignatureHistory: async function () { return _devSigHistory.map(function (x) { return x.slice(); }); },
        saveSignatureHistory: async function (l) { _devSigHistory = (l || []).map(function (x) { return x.slice(); }); return { saved: true }; },
        commitReliquary: async function () {
            console.log('[DEV MOCK] commitReliquary() → simulated success');
            return { success: true, committed: true };
        },
        inspectReliquary: async function () {
            console.log('[DEV MOCK] inspectReliquary() → empty archive');
            return { found: false, entries: [] };
        },
        checkReliquary: async function (filename, password, seedHash) {
            console.log('[DEV MOCK] checkReliquary() → "wrong" opens nothing, anything else opens');
            await new Promise(function (r) { setTimeout(r, 400); });
            if (password === 'wrong') return { ok: false, error: 'Incorrect password or corrupted archive.' };
            return { ok: true, demo: true, seed: true, seedMatch: seedHash ? true : null,
                     codex: true, codexCount: 3, cipher: true, cipherCount: 1, settings: true };
        },
        listBackups: async function () {
            console.log('[DEV MOCK] listBackups() → empty list');
            return [];
        },
        exportToTransfer: async function () {
            console.log('[DEV MOCK] exportToTransfer() → simulated success');
            return { success: true };
        },

        // --- Coldcard (dev mock). Behavior via the console:
        //   window._devColdcard = 'refuse' | 'absent' | 'nochange'
        coldcardGetPairing: async function () { return _devCcPairing; },
        coldcardDetect: async function () {
            await new Promise(function (r) { setTimeout(r, 600); });
            if (window._devColdcard === 'absent') return { ok: false, status: 'not_connected', error: '[DEV MOCK] No Coldcard found. Plug it in, unlock it with your PIN, and make sure USB is turned on.' };
            return { ok: true, status: 'detected', xfp: window._devColdcardXfp || 'DECAF002', serial: 'DEVMOCK0001', master_xpub: 'xpub-dev-mock' };
        },
        coldcardPair: async function (xfp) {
            _devCcPairing = { xfp: String(xfp).toUpperCase(), serial: 'DEVMOCK0001', pairedAt: new Date().toISOString(), temporary: false };
            return { ok: true, status: 'paired', xfp: _devCcPairing.xfp };
        },
        coldcardUnpair: async function () { _devCcPairing = null; return { ok: true, status: 'unpaired' }; },
        coldcardSign: async function (bytes) {
            console.log('[DEV MOCK] coldcardSign() — mode:', window._devColdcard || 'nochange');
            await new Promise(function (r) { setTimeout(r, 2000); });
            if (window._devColdcard === 'refuse') return { ok: false, status: 'refused', error: '[DEV MOCK] You declined the transaction on the Coldcard. Nothing was signed.' };
            if (window._devColdcard === 'absent') return { ok: false, status: 'not_connected', error: '[DEV MOCK] No Coldcard found.' };
            // A mock cannot produce a real signature: return the PSBT unchanged.
            return { ok: true, status: 'signed', psbtBytes: bytes };
        },

        // --- Trezor One (dev mock). Behavior via the console:
        //   window._devTrezor = 'wrongpin' | 'refuse' | 'absent' | 'unlocked'
        //   window._devTrezorXfp / window._devColdcardXfp = fingerprint the mocks report
        // Any PIN positions unlock it (unless 'wrongpin'). Like the real
        // device, a detect between prompt and send cancels the PIN request.
        trezorGetPairing: async function () { return _devTzPairing; },
        trezorDetect: async function () {
            await new Promise(function (r) { setTimeout(r, 500); });
            _devTzPinShown = false;
            if (window._devTrezor === 'absent') return { ok: false, status: 'not_connected', error: '[DEV MOCK] No Trezor found. Plug it in and try again.' };
            var unlocked = _devTzUnlocked || window._devTrezor === 'unlocked';
            if (window._devTzState && window._devTzState.wiped) return { ok: false, status: 'no_seed', error: '[DEV MOCK] The Trezor has no seed set up.' };
            var r = { ok: true, status: 'detected', path: 'webusb:001:2', model: 'trezor_1', locked: !unlocked, passphrase_protection: !!(window._devTzState && window._devTzState.pp), firmware: '1.12.1' };
            if (unlocked) { r.xfp = window._devTrezorXfp || 'C0FFEE01'; r.id_xpub = 'xpub-dev-mock-trezor'; }
            return r;
        },
        trezorPromptPin: async function () {
            await new Promise(function (r) { setTimeout(r, 500); });
            if (_devTzUnlocked) return { ok: true, status: 'unlocked' };
            _devTzPinShown = true;
            return { ok: true, status: 'pin_requested', path: 'webusb:001:2' };
        },
        trezorSendPin: async function (path, positions) {
            await new Promise(function (r) { setTimeout(r, 500); });
            console.log('[DEV MOCK] trezorSendPin() — ' + String(positions || '').length + ' position(s)');
            if (!_devTzPinShown) return { ok: false, status: 'error', error: '[DEV MOCK] The Trezor was not showing a PIN grid (was it detected in between?).' };
            _devTzPinShown = false;
            if (window._devTrezor === 'wrongpin') return { ok: false, status: 'wrong_pin', error: '[DEV MOCK] The Trezor did not accept that PIN. It makes you wait a little longer after each wrong try. Start the PIN entry again.' };
            _devTzUnlocked = true;
            return { ok: true, status: 'unlocked', path: path };
        },
        // Trezor settings / wipe / recovery (dev mock): a pretend Trezor One
        // that asks its questions through onQuestion like the real helper.
        //   window._devTrezor = 'refuse' (decline on the Trezor)
        trezorSetPassphraseProtection: async function (enable, onQuestion) {
            var st = window._devTzState = window._devTzState || {};
            await onQuestion({ need: 'button', seq: 1 });
            await new Promise(function (r) { setTimeout(r, 900); });
            if (window._devTrezor === 'refuse') return { ok: false, status: 'refused', error: '[DEV MOCK] You declined on the Trezor. The setting is unchanged.' };
            var changed = !!st.pp !== !!enable; st.pp = !!enable;
            return { ok: true, status: 'passphrase_setting', passphrase_protection: !!enable, changed: changed };
        },
        trezorWipe: async function (xfp, onQuestion) {
            var st = window._devTzState = window._devTzState || {};
            await onQuestion({ need: 'button', seq: 1 });
            await new Promise(function (r) { setTimeout(r, 900); });
            if (window._devTrezor === 'refuse') return { ok: false, status: 'refused', error: '[DEV MOCK] You declined on the Trezor. Nothing was erased.' };
            st.wiped = true; _devTzPairing = null; _devTzUnlocked = false;
            return { ok: true, status: 'wiped' };
        },
        trezorRecover: async function (n, pp, onQuestion, method) {
            var st = window._devTzState = window._devTzState || {};
            var no = { ok: false, status: 'refused', error: '[DEV MOCK] Recovery canceled. The Trezor has no seed: start the recovery again.' };
            if (!st.wiped) return { ok: false, status: 'initialized', error: '[DEV MOCK] This Trezor already has a seed. Erase it first (Wipe), then recover.' };
            var seq = 0, a, relaxed = false;
            if (method === 'words' && Number(n) < 24) {
                await onQuestion({ need: 'button', step: 'safety_checks', seq: ++seq });
                await new Promise(function (r) { setTimeout(r, 600); });
                relaxed = true;
            }
            a = await onQuestion({ need: 'pin', kind: 'new_first', seq: ++seq }); if (!a || a.cancel) return no;
            a = await onQuestion({ need: 'pin', kind: 'new_second', seq: ++seq }); if (!a || a.cancel) return no;
            var got = [];
            if (method === 'words') {
                for (var i = 0; i < Number(n) + 2; i++) {
                    a = await onQuestion({ need: 'word', seq: ++seq });
                    if (!a || a.cancel) return no;
                    got.push(a.word);
                }
                window._devTzWordsTyped = got;
            } else {
                // Like the Trezor One: 4 steps per word, Back undoes a step
                // (at a word's first step, the whole previous word).
                var k = 0;
                while (true) {
                    a = await onQuestion({ need: 'matrix', layout: k % 4 === 3 ? 6 : 9, word: Math.floor(k / 4) + 1, level: k % 4, of: Number(n), step: 'recover', seq: ++seq });
                    if (!a || a.cancel) return no;
                    got.push(a.position);
                    if (a.position === 'back') { k = (k % 4 === 0) ? Math.max(0, k - 4) : k - 1; continue; }
                    if (k % 4 === 3 && Math.floor(k / 4) + 1 === Number(n)) break;
                    k++;
                }
                window._devTzGridClicks = got;
            }
            st.wiped = false; st.pp = !!pp; _devTzUnlocked = true;
            return { ok: true, status: 'recovered', xfp: 'C0FFEE01', passphrase_protection: !!pp, method: method || 'advanced', safety_checks_relaxed: relaxed };
        },
        trezorPair: async function (xfp) {
            _devTzPairing = { xfp: String(xfp).toUpperCase(), pairedAt: new Date().toISOString(), temporary: false };
            return { ok: true, status: 'paired', xfp: _devTzPairing.xfp };
        },
        trezorUnpair: async function () { _devTzPairing = null; return { ok: true, status: 'unpaired' }; },
        // With a passphrase: window._devTrezorPpXfp = the passphrase wallet's
        // (window._devTrezorPpOff = true: passphrase protection is off)
        // fingerprint the mock reports (else it pretends the passphrase is wrong).
        trezorSign: async function (bytes, passphrase) {
            console.log('[DEV MOCK] trezorSign() — mode:', window._devTrezor || 'nochange', passphrase ? '(with passphrase)' : '');
            await new Promise(function (r) { setTimeout(r, 2000); });
            if (passphrase) {
                if (window._devTrezorPpOff) return { ok: false, status: 'passphrase_off', error: '[DEV MOCK] Passphrase protection is off on this Trezor, so it would ignore the passphrase and sign with its standard wallet. Nothing was sent.' };
                if (!window._devTrezorPpXfp) return { ok: false, status: 'wrong_passphrase', error: '[DEV MOCK] This passphrase opens the Trezor\u2019s wallet FEEDFACE, but this transaction needs another key. Check the passphrase. Nothing was sent to sign.' };
                return { ok: true, status: 'signed', psbtBytes: bytes, changed: false, passphraseXfp: window._devTrezorPpXfp };
            }
            if (window._devTrezor === 'refuse') return { ok: false, status: 'refused', error: '[DEV MOCK] You declined on the Trezor. Nothing was signed.' };
            if (window._devTrezor === 'absent') return { ok: false, status: 'not_connected', error: '[DEV MOCK] No Trezor found.' };
            // A mock cannot produce a real signature: return the PSBT unchanged.
            return { ok: true, status: 'signed', psbtBytes: bytes, changed: false };
        },
        // Cosigner import: real keys from fixed TEST seeds (never use them for
        // funds), so a multisig built in dev mode has valid addresses.
        //   window._devColdcard / window._devTrezor = 'absent' to simulate no device
        coldcardXpub: async function (deriv) {
            await new Promise(function (r) { setTimeout(r, 600); });
            if (window._devColdcard === 'absent') return { ok: false, status: 'not_connected', error: '[DEV MOCK] No Coldcard found. Plug it in, unlock it with your PIN, and make sure USB is turned on.' };
            return _devMockXpub('legal winner thank year wave sausage worth useful legal winner thank yellow', deriv);
        },
        // Passphrase over USB: the mock "Coldcard" holds the dev seed (so the
        // expected fingerprint matches) unless window._devColdcardXfp is set.
        //   window._devColdcard = 'refuse' | 'absent'
        coldcardSendPassphrase: async function (pw) {
            await new Promise(function (r) { setTimeout(r, 1500); });
            if (window._devColdcard === 'refuse') return { ok: false, status: 'refused', error: '[DEV MOCK] You pressed X on the Coldcard. It stays on the wallet it was using.' };
            if (window._devColdcard === 'absent') return { ok: false, status: 'not_connected', error: '[DEV MOCK] No Coldcard found. Plug it in, unlock it with your PIN, and make sure USB is turned on (Settings > Hardware On/Off > USB).' };
            var mn = (_currentSeed && _currentSeed.mnemonic) || 'legal winner thank year wave sausage worth useful legal winner thank yellow';
            var root = window.BtcMath.HDKey.fromMasterSeed(await window.BtcMath.bip39.mnemonicToSeed(mn, pw));
            var before = window._devColdcardXfp || await _recoveryFingerprint(mn);
            return { ok: true, status: 'passphrase', xfpBefore: before, xpub: root.publicExtendedKey };
        },
        // Seed over USB (as a temporary seed): afterwards the mock "Coldcard"
        // reports the sent seed's fingerprint on detect, as if OK was pressed.
        //   window._devColdcard = 'absent' | 'busy'; window._devCcIgnore = true (as if X was pressed)
        coldcardSendSeed: async function (entropyHex) {
            await new Promise(function (r) { setTimeout(r, 900); });
            if (window._devColdcard === 'absent') return { ok: false, status: 'not_connected', error: '[DEV MOCK] No Coldcard found. Plug it in, unlock it with your PIN, and make sure USB is turned on (Settings > Hardware On/Off > USB).' };
            if (window._devColdcard === 'busy') return { ok: false, status: 'busy', error: '[DEV MOCK] The Coldcard is busy. Finish or cancel what is on its screen, then try again.' };
            var before = window._devColdcardXfp || 'DECAF002';
            var bytes = new Uint8Array(entropyHex.match(/../g).map(function (h) { return parseInt(h, 16); }));
            var mn = window.BtcMath.bip39.entropyToMnemonic(bytes, window.BtcMath.wordlist);
            if (!window._devCcIgnore) window._devColdcardXfp = await _recoveryFingerprint(mn);
            return { ok: true, status: 'seed_sent', xfpBefore: before };
        },
        // COLDCARD backup over USB: set window._devColdcardBackupB64 to a
        // backup.7z (base64) to simulate one; otherwise no device.
        coldcardBackup: async function () {
            await new Promise(function (r) { setTimeout(r, 900); });
            if (window._devColdcard === 'refuse') return { ok: false, status: 'refused', error: '[DEV MOCK] You declined the backup on the Coldcard. Nothing was sent.' };
            if (!window._devColdcardBackupB64) return { ok: false, status: 'not_connected', error: '[DEV MOCK] No Coldcard found. Plug it in, unlock it with your PIN, and make sure USB is turned on (Settings > Hardware On/Off > USB).' };
            var bin = atob(window._devColdcardBackupB64), out = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            return { ok: true, status: 'backup', bytes: out, xfp: 'B8688DF1', sha256: '' };
        },
        trezorXpub: async function (deriv) {
            await new Promise(function (r) { setTimeout(r, 600); });
            if (window._devTrezor === 'absent') return { ok: false, status: 'not_connected', error: '[DEV MOCK] No Trezor found.' };
            if (!(_devTzUnlocked || window._devTrezor === 'unlocked')) return { ok: false, status: 'locked', error: '[DEV MOCK] The Trezor is locked.' };
            var r = await _devMockXpub('letter advice cage absurd amount doctor acoustic avoid letter advice cage above', deriv);
            if (r.ok) r.passphrase_protection = false;
            return r;
        },
        listTransfer: async function () { return []; }
    };

    // Documents: the real bridge (shared/boot.js) keeps them in memory when
    // it isn't on a flash drive; it reaches us through the setter below.
    var _realOS = null;
    ['listDocuments', 'readDocument', 'saveDocument', 'renameDocument', 'deleteDocument'].forEach(function (n) {
        mockOS[n] = function () {
            if (!_realOS || typeof _realOS[n] !== 'function') return Promise.resolve({ ok: false, saved: false, documents: [], error: 'Documents aren\u2019t ready yet.' });
            return _realOS[n].apply(_realOS, arguments);
        };
    });
    Object.defineProperty(mockOS, 'DOC_MAX_BYTES', { get: function () { return (_realOS && _realOS.DOC_MAX_BYTES) || 100 * 1024 * 1024; } });

    // 2FA accounts, in memory (same identity rule as shared/boot.js:
    // issuer + account + secret). Kept here, not in the real bridge, so
    // restoring a backup can replace them.
    var _dev2fa = new Map();
    function _dev2faKey(a) { return [a && a.issuer, a && a.account, a && a.secret].map(function (x) { return String(x || ''); }).join('\u0000'); }
    mockOS.save2fa = async function (accounts) {
        if (!Array.isArray(accounts) || accounts.length === 0) return { saved: false, error: 'No accounts to save.' };
        var added = 0;
        accounts.forEach(function (a) { var k = _dev2faKey(a); if (!_dev2fa.has(k)) added++; _dev2fa.set(k, JSON.parse(JSON.stringify(a))); });
        return { saved: true, added: added, total: _dev2fa.size };
    };
    mockOS.delete2fa = async function (a) { return { deleted: _dev2fa.delete(_dev2faKey(a)) }; };
    mockOS.load2fa = async function () { return { accounts: Array.from(_dev2fa.values()).map(function (a) { return JSON.parse(JSON.stringify(a)); }) }; };

    // -----------------------------------------------------------
    // Encrypted Backup, in the browser (dev server and demo file).
    // The OS makes real backups with 7z; here the in-memory vault is
    // written as JSON, encrypted with AES-256-GCM under a key from the
    // password (PBKDF2-SHA256, 600,000 rounds, random salt), saved to the
    // Transfer Drive as Safekeep_backup_DATE.skdemo (downloaded too, in the
    // demo). The same password opens it in the demo or the dev server.
    // File: "SKDEMOBK1" | salt(16) | iv(12) | ciphertext+tag.
    // -----------------------------------------------------------
    var _BK_MAGIC = 'SKDEMOBK1';
    var _BK_ITER = 600000;
    var _bkPending = null;   // { filename, data } between unlock and restore
    function _bkB64(u8) { var s = ''; for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
    function _bkUnB64(b) { var s = atob(b), u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
    async function _bkKey(password, salt) {
        var base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
        return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt, iterations: _BK_ITER, hash: 'SHA-256' }, base,
            { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    }
    async function _bkEncrypt(obj, password) {
        var salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
        var ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, await _bkKey(password, salt),
            new TextEncoder().encode(JSON.stringify(obj))));
        var magic = new TextEncoder().encode(_BK_MAGIC);
        var out = new Uint8Array(magic.length + 28 + ct.length);
        out.set(magic, 0); out.set(salt, magic.length); out.set(iv, magic.length + 16); out.set(ct, magic.length + 28);
        return out;
    }
    async function _bkDecrypt(bytes, password) {
        var m = _BK_MAGIC.length;
        if (!bytes || bytes.length < m + 29 || new TextDecoder().decode(bytes.subarray(0, m)) !== _BK_MAGIC) throw new Error('This isn’t a SafeKeep demo backup.');
        var pt;
        try { pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(m + 16, m + 28) }, await _bkKey(password, bytes.subarray(m, m + 16)), bytes.subarray(m + 28)); }
        catch (e) { throw new Error('Incorrect password or corrupted archive.'); }
        var data = JSON.parse(new TextDecoder().decode(pt));
        if (!data || data.format !== 'safekeep-demo-backup' || data.version !== 1 || typeof data.items !== 'object') throw new Error('This backup can’t be read here.');
        return data;
    }
    function _bkDrive() { return window.vaultTransferDriveHandle || null; }
    async function _bkRead(filename) {
        var h = _bkDrive();
        if (!h) throw new Error('The Transfer Drive isn’t mounted.');
        var f = await (await h.getFileHandle(filename)).getFile();
        return new Uint8Array(await f.arrayBuffer());
    }
    function _bkClone(x) { return JSON.parse(JSON.stringify(x)); }
    function _bkManifest(items) {
        var n = function (o) { return o ? (Array.isArray(o) ? o.length : Object.keys(o).length) : 0; };
        return {
            codex: !!items.codex, codexCount: n(items.codex),
            documents: !!items.documents, documentsCount: n(items.documents),
            settings: !!items.settings, cipher: !!items.cipher, cipherCount: n(items.cipher),
            twofaCount: n(items.twofa), seedVaultCount: n(items.seed && items.seed.seedVault),
            seed: !!(items.seed && items.seed.master)
        };
    }
    mockOS.createReliquary = async function (selections, password, payload, opts) {
        if (!Array.isArray(selections) || !selections.length) return { created: false, error: 'Select at least one item.' };
        if (!password) return { created: false, error: 'Encryption password is required.' };
        var h = _bkDrive();
        if (!h) return { created: false, error: 'The Transfer Drive isn’t mounted.' };
        var items = {};
        if (selections.indexOf('codex') >= 0) items.codex = _bkClone(_notesStore);
        if (selections.indexOf('cipher') >= 0) items.cipher = _bkClone(_passphraseStore);
        if (selections.indexOf('twofa') >= 0) items.twofa = Array.from(_dev2fa.values()).map(_bkClone);
        if (selections.indexOf('settings') >= 0) items.settings = { app: _bkClone((payload && payload.settings) || {}), savedWallets: _bkClone(_devSavedWallets),
            receiveIndex: _bkClone(_devReceiveIndex), signatureHistory: _bkClone(_devSigHistory) };
        if (selections.indexOf('seed') >= 0) items.seed = { master: _currentSeed ? { mnemonic: _currentSeed.mnemonic } : null,
            seedVault: (opts && opts.seedVault === false) ? [] : _bkClone(_devSeedVault) };
        if (selections.indexOf('documents') >= 0) {
            items.documents = [];
            var l = await mockOS.listDocuments();
            for (var i = 0; i < ((l && l.documents) || []).length; i++) {
                var d = l.documents[i], r = await mockOS.readDocument(d.id);
                if (r && r.ok) items.documents.push({ name: d.name, b64: _bkB64(r.bytes) });
            }
        }
        var day = new Date().toISOString().slice(0, 10);
        var filename = 'Safekeep_backup_' + day + '.skdemo';
        var bytes = await _bkEncrypt({ format: 'safekeep-demo-backup', version: 1, created: new Date().toISOString(), items: items }, password);
        var w = await (await h.getFileHandle(filename, { create: true })).createWritable();
        await w.write(new Blob([bytes]));
        await w.close();
        _devLastBackup = { date: new Date().toISOString(), filename: filename, items: selections.slice() };
        _devBackupChanges = { tracked: true, changed: false, items: {} };
        return { created: true, filename: filename };
    };
    mockOS.listBackups = async function () {
        var h = _bkDrive();
        if (!h || typeof h._list !== 'function') return [];
        return (await h._list()).map(function (f) { return f.name; }).filter(function (n) { return /\.skdemo$/i.test(n); });
    };
    mockOS.inspectReliquary = async function (filename, password) {
        try {
            var data = await _bkDecrypt(await _bkRead(filename), password);
            _bkPending = { filename: filename, data: data };
            return { unlocked: true, manifest: _bkManifest(data.items) };
        } catch (e) { return { unlocked: false, error: e.message }; }
    };
    mockOS.checkReliquary = async function (filename, password, seedHash) {
        try {
            var data = await _bkDecrypt(await _bkRead(filename), password);
            var m = _bkManifest(data.items), match = null;
            if (m.seed && seedHash) {
                var norm = String(data.items.seed.master.mnemonic).normalize('NFKD').toLowerCase().trim().split(/\s+/).join(' ');
                var dg = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(norm)));
                match = Array.from(dg).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('') === seedHash;
            }
            return Object.assign({ ok: true, seedMatch: match }, m);
        } catch (e) { return { ok: false, error: e.message }; }
    };
    mockOS.commitReliquary = async function (mode, filename, password) {
        var data;
        try {
            data = (_bkPending && _bkPending.filename === filename) ? _bkPending.data : await _bkDecrypt(await _bkRead(filename), password);
        } catch (e) { return { committed: false, error: e.message }; }
        _bkPending = null;
        var it = data.items, seed = null;
        if (it.codex) { Object.keys(_notesStore).forEach(function (k) { delete _notesStore[k]; }); Object.assign(_notesStore, it.codex); }
        if (it.cipher) { Object.keys(_passphraseStore).forEach(function (k) { delete _passphraseStore[k]; }); Object.assign(_passphraseStore, it.cipher); }
        if (it.twofa) { _dev2fa.clear(); it.twofa.forEach(function (a) { _dev2fa.set(_dev2faKey(a), a); }); }
        if (it.settings) {
            _devSavedWallets = it.settings.savedWallets || [];
            _devReceiveIndex = it.settings.receiveIndex || {};
            _devSigHistory = it.settings.signatureHistory || [];
            Object.keys(it.settings.app || {}).forEach(function (k) { try { localStorage.setItem(k, it.settings.app[k]); } catch (_) {} });
        }
        if (it.documents) {
            var l = await mockOS.listDocuments();
            for (var i = 0; i < ((l && l.documents) || []).length; i++) await mockOS.deleteDocument(l.documents[i].id);
            for (var j = 0; j < it.documents.length; j++) await mockOS.saveDocument(it.documents[j].name, _bkUnB64(it.documents[j].b64));
        }
        if (it.seed) {
            _devSeedVault = it.seed.seedVault || [];
            if (it.seed.master && it.seed.master.mnemonic) seed = await mockOS.restoreMasterSeed(it.seed.master.mnemonic);
        }
        // No page reload here: in memory, a reload would erase what was restored.
        return { committed: true, inPlace: true, seed: seed };
    };

    // -----------------------------------------------------------
    // 4. INSTALL MOCK — sticky override that survives boot-entry.js
    // -----------------------------------------------------------
    // shared/boot.js (when Vite dev-server resolves it) will try to
    // reassign window.SafeKeepOS = <real>. The property descriptor
    // below swallows that assignment — the mock is sticky for the
    // lifetime of the dev session.
    try {
        var backing = mockOS;
        Object.defineProperty(window, 'SafeKeepOS', {
            get: function () { return backing; },
            set: function (v) {
                if (v && v._isMock) { backing = v; return; }
                // Production module tried to replace us — ignore it, but keep
                // it: its in-memory Documents are used above.
                if (v && typeof v === 'object') _realOS = v;
                console.log('[DEV MOCK] Ignored SafeKeepOS reassignment (sticky mock active).');
            },
            configurable: true
        });
    } catch (e) {
        // Extremely old engine fallback.
        window.SafeKeepOS = mockOS;
    }

    // Mock SeedSession too (the preview stub at 7461 would install a
    // minimal one, but by fixing it here we pre-empt any races).
    try {
        var _session = null, _sessionPP = '';
        var seedSessionMock = {
            _isMock: true,
            get:             function ()   { return _session; },
            set:             function (s)  { _session = s; },
            clear:           function ()   { _session = null; _sessionPP = ''; },
            setPassphrase:   function (pp) { _sessionPP = pp || ''; },
            getPassphrase:   function ()   { return _sessionPP; },
            clearPassphrase: function ()   { _sessionPP = ''; }
        };
        var seedBacking = seedSessionMock;
        Object.defineProperty(window, 'SeedSession', {
            get: function () { return seedBacking; },
            set: function (v) {
                if (v && v._isMock) { seedBacking = v; return; }
                console.log('[DEV MOCK] Ignored SeedSession reassignment (sticky mock active).');
            },
            configurable: true
        });
    } catch (e) { /* noop */ }

    function _baseUrl() {
        // Strip any existing devMode= param, preserve everything else.
        var search = (window.location.search || '').replace(/([?&])devMode=[^&]*(&|$)/, function (_, p, t) {
            return t === '&' ? p : '';
        });
        if (search === '?') search = '';
        return window.location.pathname + search;
    }

    function _modeUrl(m) {
        var base = _baseUrl();
        var sep = (base.indexOf('?') >= 0) ? '&' : '?';
        return base + sep + 'devMode=' + m;
    }

    function _injectDrawer() {
        if (document.getElementById('skb-dev-drawer')) return;

        var panel = document.createElement('div');
        panel.id = 'skb-dev-drawer';
        panel.style.cssText =
            'position: fixed; bottom: 12px; right: 12px; z-index: 999998; ' +
            'background: #0b0b0b; color: #fff; border: 2px solid #f97316; ' +
            'border-radius: 10px; padding: 10px 12px; ' +
            'font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; ' +
            'min-width: 240px; max-width: 280px; ' +
            'box-shadow: 0 6px 24px rgba(0,0,0,0.55);';

        var linkStyle =
            'display:block;color:#fff;text-decoration:none;padding:5px 8px;' +
            'background:#1f1f1f;border-radius:4px;border:1px solid #2a2a2a;' +
            'font-size:11px;';
        var linkStyleActive =
            linkStyle.replace('#1f1f1f', '#f97316').replace('#2a2a2a', '#f97316') +
            'color:#000;font-weight:700;';

        function _link(mode, label) {
            var style = (mode === devMode) ? linkStyleActive : linkStyle;
            return '<a href="' + _modeUrl(mode) + '" style="' + style + '">' + label + '</a>';
        }

        panel.innerHTML =
            '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">' +
                '<span style="font-weight:900;color:#f97316;letter-spacing:0.12em;font-size:11px;">DEV DRAWER</span>' +
                '<button id="skb-dev-collapse" type="button" aria-label="Collapse" ' +
                    'style="background:transparent;color:#999;border:0;cursor:pointer;' +
                    'font-family:inherit;font-size:14px;line-height:1;padding:0 4px;">\u2013</button>' +
            '</div>' +
            '<div style="font-size:10px;color:#aaa;margin-bottom:6px;">' +
                'Boot mode: <strong style="color:#f97316">' + devMode + '</strong>' +
            '</div>' +
            '<div style="display:flex;flex-direction:column;gap:3px;">' +
                _link('normal',    '\u2192 Normal (empty vault)') +
                _link('seeded',    '\u2192 Seeded (vault has seed)') +
                _link('ephemeral', '\u2192 Temporary Boot (RAM only)') +
                _link('amnesia',   '\u2192 Temporary Session mode') +
                _link('seedfree',  '\u2192 Seed not kept (vault open)') +
            '</div>' +
            '<div style="margin-top:8px;display:flex;gap:4px;">' +
                '<button id="skb-dev-reset" type="button" ' +
                    'style="flex:1;background:#7f1d1d;color:#fff;border:0;' +
                    'padding:5px 0;border-radius:4px;cursor:pointer;' +
                    'font-family:inherit;font-size:11px;font-weight:700;">Reset state</button>' +
                '<button id="skb-dev-seed" type="button" ' +
                    'style="flex:1;background:#1e3a8a;color:#fff;border:0;' +
                    'padding:5px 0;border-radius:4px;cursor:pointer;' +
                    'font-family:inherit;font-size:11px;font-weight:700;">Load test seed</button>' +
            '</div>' +
            '<div style="margin-top:6px;font-size:9.5px;color:#666;line-height:1.35;">' +
                'Mock: ' + mockOS._mockLabel +
            '</div>';

        document.body.appendChild(panel);

        document.getElementById('skb-dev-collapse').addEventListener('click', function () {
            panel.style.display = 'none';
            var pill = document.createElement('button');
            pill.id = 'skb-dev-pill';
            pill.type = 'button';
            pill.textContent = 'DEV';
            pill.style.cssText =
                'position:fixed;bottom:12px;right:12px;z-index:999998;' +
                'background:#f97316;color:#000;border:0;border-radius:999px;' +
                'padding:6px 14px;font-family:ui-monospace,Menlo,monospace;' +
                'font-weight:900;cursor:pointer;font-size:11px;letter-spacing:0.1em;' +
                'box-shadow:0 4px 14px rgba(249,115,22,0.5);';
            pill.addEventListener('click', function () {
                panel.style.display = 'block';
                pill.remove();
            });
            document.body.appendChild(pill);
        });

        document.getElementById('skb-dev-reset').addEventListener('click', function () {
            try { sessionStorage.clear(); } catch (e) { /* noop */ }
            try {
                localStorage.removeItem('safekeepTheme');
                localStorage.removeItem('safekeepUiScale');
            } catch (e) { /* noop */ }
            _passphraseStore = {}; _notesStore = {};
            _fingerprint = null; _currentSeed = null; _passphrase = '';
            window.location.href = _modeUrl('normal');
        });

        document.getElementById('skb-dev-seed').addEventListener('click', async function () {
            try {
                await mockOS.restoreMasterSeed(DUMMY_MN_24);
                if (typeof window.transitionToDashboard === 'function') {
                    window.transitionToDashboard({
                        mnemonic: DUMMY_MN_24,
                        fingerprint: DUMMY_FP,
                        wordCount: 24,
                        diskVerified: true
                    });
                }
                _devAnnounce('Test seed loaded → ' + DUMMY_FP);
            } catch (e) {
                console.warn('[DEV MOCK] load test seed failed:', e);
            }
        });
    }

    function _devAnnounce(msg) {
        if (isDemo) return;   // developer messages aren't shown in the demo
        try {
            var el = document.getElementById('skb-dev-toast');
            if (!el) {
                el = document.createElement('div');
                el.id = 'skb-dev-toast';
                el.style.cssText =
                    'position:fixed;bottom:12px;left:12px;z-index:999999;' +
                    'background:#0b0b0b;color:#f97316;padding:7px 14px;' +
                    'border:1px solid #f97316;border-radius:6px;' +
                    'font-family:ui-monospace,Menlo,monospace;font-size:11px;' +
                    'font-weight:700;box-shadow:0 4px 18px rgba(0,0,0,0.5);' +
                    'max-width:60vw;';
                document.body.appendChild(el);
            }
            el.textContent = '[DEV] ' + msg;
            el.style.display = 'block';
            clearTimeout(window._SKB_DEV_TOAST_TIMER);
            window._SKB_DEV_TOAST_TIMER = setTimeout(function () {
                if (el) el.style.display = 'none';
            }, 3200);
        } catch (e) { /* swallow — toast is cosmetic */ }
    }
    window._devAnnounce = _devAnnounce;

    // -----------------------------------------------------------
    // 6. MODE-SPECIFIC POST-BOOT SETUP
    // -----------------------------------------------------------
    function _applyMode() {
        if (devMode === 'amnesia') {
            try { sessionStorage.setItem('safekeep_amnesia', '1'); } catch (e) { /* noop */ }
        } else {
            // Other modes: clear any lingering amnesia flag from a
            // previous dev navigation so mode switches are clean.
            try { sessionStorage.removeItem('safekeep_amnesia'); } catch (e) { /* noop */ }
        }

        if (devMode === 'seeded') {
            // Push a synthetic dashboard transition. We wait a tick to
            // give boot-entry.js's DOMContentLoaded handler (if Vite
            // loaded it) a chance to fire onBootComplete first, then
            // overlay the dashboard state.
            //
            // CRITICAL: also push the dummy seed into window.SeedSession.
            // transitionToDashboard() ONLY paints the dashboard UI — it
            // does NOT write to SeedSession. Without this set(), the
            // PSBT signer (and Shamir, XOR, etc.) sees an empty session
            // and can't operate. This mirrors what shared/boot.js does
            // in production after fetching master-seed.json.
            //
            // DUMMY_FP ('5436d724') is the real BIP-32 master fingerprint
            // of the abandon×23+art test vector — verified, not a stub.
            setTimeout(function () {
                try {
                    if (window.SeedSession && typeof window.SeedSession.set === 'function') {
                        window.SeedSession.set({
                            type: 'seed',
                            mnemonic:    DUMMY_MN_24,
                            fingerprint: DUMMY_FP,
                            label:       'Master Seed',
                            keyFormat:   'slip132',
                            addressType: '84',
                            wordCount:   24,
                            default:     true
                        });
                    } else {
                        console.warn('[DEV MOCK] SeedSession not yet loaded — PSBT signer will see empty session until seed re-loaded.');
                    }
                    if (typeof window.transitionToDashboard === 'function') {
                        window.transitionToDashboard({
                            mnemonic:     DUMMY_MN_24,
                            fingerprint:  DUMMY_FP,
                            wordCount:    24,
                            diskVerified: true
                        });
                    } else {
                        console.warn('[DEV MOCK] transitionToDashboard not yet defined — seed not rendered.');
                    }
                } catch (e) { console.warn('[DEV MOCK] seeded transition failed:', e); }
            }, 350);
        }
    }

    // -----------------------------------------------------------
    // 7. BOOT FALLBACK — for plain static servers (no Vite)
    // -----------------------------------------------------------
    // Vite dev-server resolves ./boot-entry.js and its node_modules
    // imports, so boot-entry.js's DOMContentLoaded handler fires
    // onBootComplete. A plain static server (python -m http.server,
    // `npx serve`, VSCode Live Server) cannot resolve the node_module
    // specifiers — boot-entry.js fails to load and onBootComplete is
    // never called. We paper over that case here: if 600ms elapses
    // past DOMContentLoaded and the boot latch hasn't flipped, we
    // drive the boot sequence ourselves against the mock.
    function _fallbackBoot() {
        if (window._bootCompleted || window._SKB_DEVBOOT_FIRED) return;
        try {
            mockOS.boot().then(function (result) {
                if (window._bootCompleted) return;
                window._SKB_DEVBOOT_FIRED = true;
                if (typeof window.onBootComplete === 'function') {
                    window.onBootComplete(result);
                } else {
                    // Extreme fallback: the main script block crashed
                    // at parse time and onBootComplete never installed.
                    // Force the welcome state into view so the dev can
                    // at least see the chrome.
                    var loading = document.getElementById('state-loading');
                    if (loading) loading.style.display = 'none';
                    var welcome = document.getElementById('state-welcome');
                    if (welcome) {
                        welcome.style.display = 'block';
                        welcome.classList.add('state-visible');
                    }
                }
            }).catch(function (e) {
                console.warn('[DEV MOCK] fallback boot failed:', e);
            });
        } catch (e) {
            console.warn('[DEV MOCK] fallback boot threw:', e);
        }
    }

    // -----------------------------------------------------------
    // 8. KICK OFF ON DOMContentLoaded
    // -----------------------------------------------------------
    function _go() {
        // Top banner disabled on request — it covered the dashboard
        // header and recovery badges. The bottom-right dev drawer
        // still renders, and the mock SafeKeepOS / dummy fingerprint
        // generator are untouched. Re-enable by uncommenting the call
        // below (the _injectBanner function itself is preserved).
        // _injectBanner();
        if (!isDemo) _injectDrawer();   // the demo shows its own banner (shared/demo-mode.js)
        _applyMode();
        setTimeout(_fallbackBoot, 600);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', _go);
    } else {
        _go();
    }

    try {
        console.log(
            '%c[DEV MODE]%c SafeKeep Live Server wrapper active — mode: ' + devMode +
            '. URL params: ?devMode=normal|seeded|ephemeral|amnesia|seedfree',
            'background:#f97316;color:#000;padding:2px 6px;font-weight:900;border-radius:3px;',
            'color:#f97316;font-weight:600;'
        );
    } catch (e) { /* noop */ }
})();
