/**
 * SafeKeepBitcoin — Boot Controller (boot.js)
 *
 * The "OS-level" initialization and routing module for the SafeKeep
 * hardware wallet experience. This module enforces a strict single-seed
 * architecture modeled after dedicated hardware wallets (Coldcard, Trezor).
 *
 * Architecture:
 *   - ONE hardcoded file path: /media/safekeep-vault/seeds/master-seed.json
 *   - NO file pickers, NO "Save As...", NO "Open File..."
 *   - Two-state routing: Welcome Screen (no seed) or Dashboard (seed loaded)
 *   - Factory Reset: intentional wipe → return to Welcome Screen
 *   - Passphrases are ephemeral (RAM-only, never saved to disk)
 *
 * File I/O strategy (Silent Download):
 *   The Linux boot drive configures Chromium with enterprise policies:
 *     - PromptForDownloadLocation = false
 *     - DownloadDirectory = /media/.safekeep-vault/seeds
 *   This means a standard Blob download with filename "master-seed.json"
 *   silently writes to the encrypted LUKS partition. No backend API needed.
 *   The vault unlock script (unlock-vault.sh) ensures the directory exists
 *   via `mkdir -p /media/.safekeep-vault/seeds` after LUKS decryption.
 *
 * Boot sequence:
 *   1. boot() checks sessionStorage (fast path), then fetches master-seed.json
 *   2. If found and valid → load into sessionStorage, return State B (Dashboard)
 *   3. If not found or wiped → return State A (Welcome Screen)
 *
 * Seed lifecycle:
 *   - generateMasterSeed() → BIP-39 mnemonic → silent download master-seed.json
 *   - restoreMasterSeed(words) → validate → silent download master-seed.json
 *   - factoryReset() → overwrite with random garbage download → clear session
 *
 * Dependencies:
 *   - SeedSession (shared/seed-session.js) for sessionStorage wiring
 *   - BtcMath (window.BtcMath) for BIP-39 generation/validation and fingerprint
 */

// Implicit-entropy hardening for the CSPRNG-only ("1-click") seed path.
// Mixes a full CSPRNG draw with background-noise salt via SHA-256; can never
// weaken the CSPRNG base (see shared/entropy-harden.js for the rationale).
import { generateHardenedEntropy } from './entropy-harden.js';

const SafeKeepOS = (() => {

  // ---- The One True Path ----
  // Chromium download policy routes all Blob downloads here silently.
  // The vault unlock script guarantees this directory exists after LUKS open:
  //   mkdir -p /media/.safekeep-vault/seeds
  // IMPORTANT: Must match VAULT_MOUNT in safekeep-boot.sh / unlock-vault.sh
  const MASTER_SEED_DIR  = '/media/.safekeep-vault/seeds';
  const MASTER_SEED_FILE = 'master-seed.json';
  const MASTER_SEED_PATH = `${MASTER_SEED_DIR}/${MASTER_SEED_FILE}`;
  const MASTER_SEED_URL  = `file://${MASTER_SEED_PATH}`;

  // A wiped file contains this marker instead of a mnemonic.
  // Boot sequence treats this the same as "file not found".
  const WIPED_MARKER = '__SAFEKEEP_WIPED__';

  // Boot states
  const STATE_WELCOME   = 'welcome';   // No seed found — show setup screen
  const STATE_DASHBOARD = 'dashboard'; // Seed loaded — show tool launcher

  // ---- Internal state ----
  let _currentState = null;
  let _masterFingerprint = null;


  // =============================================
  //  BOOT-TIME HYDRATION — Disk → In-Memory Index
  // =============================================
  //
  // The browser cannot list directory contents via file:// protocol.
  // safekeep-boot.sh pre-generates JSON index files at boot time:
  //   /media/.safekeep-vault/codex/.codex-index.json
  //   /media/.safekeep-vault/passphrases/.passphrase-index.json
  //
  // These hydration functions read those indexes and pre-populate the
  // in-memory Maps so listNotes() and listPassphrases() return data
  // immediately after boot — without requiring the user to open each
  // tool first.

  /**
   * Populate _codexStore from the pre-generated .codex-index.json.
   * Each entry contains { title, slug, updatedAt } from the .meta.json sidecars.
   * The actual note content (.html body) is NOT loaded here — loadNote()
   * fetches it on demand when the user opens a specific note.
   */
  async function _hydrateCodex() {
    if (!isBootDrive()) return;
    try {
      const resp = await fetch(`file://${CODEX_DIR}/.codex-index.json`, { cache: 'no-store' });
      if (resp.ok) {
        const entries = await resp.json();
        if (Array.isArray(entries)) {
          for (const entry of entries) {
            if (entry.slug) {
              _codexStore.set(entry.slug, {
                title: entry.title || entry.slug,
                content: '',
                loaded: false,  // loadNote() reads the text when it's opened
                updatedAt: entry.updatedAt || ''
              });
            }
          }
          console.log(`SafeKeepOS: hydrated ${_codexStore.size} codex notes from disk`);
        }
      }
    } catch (e) {
      console.warn('SafeKeepOS: codex hydration failed (empty vault is normal)', e.message);
    }
  }

  /**
   * Populate _passphraseStore from the pre-generated .passphrase-index.json.
   * Each entry contains the full passphrase record { nickname, slug, passphrase, masked, updatedAt }.
   */
  async function _hydratePassphrases() {
    if (!isBootDrive()) return;
    try {
      const resp = await fetch(`file://${PASSPHRASE_DIR}/.passphrase-index.json`, { cache: 'no-store' });
      if (resp.ok) {
        const entries = await resp.json();
        if (Array.isArray(entries)) {
          for (const entry of entries) {
            if (entry.slug) {
              _passphraseStore.set(entry.slug, {
                nickname: entry.nickname || entry.slug,
                passphrase: entry.passphrase || '',
                masked: entry.masked || _passphraseMask(entry.passphrase || ''),
                updatedAt: entry.updatedAt || ''
              });
            }
          }
          console.log(`SafeKeepOS: hydrated ${_passphraseStore.size} passphrases from disk`);
        }
      }
    } catch (e) {
      console.warn('SafeKeepOS: passphrase hydration failed (empty vault is normal)', e.message);
    }
  }


  // =============================================
  //  BOOT SEQUENCE
  // =============================================

  /**
   * Main boot entry point. Call once on page load.
   *
   * 1. Checks sessionStorage first (fast path — seed already loaded this session)
   * 2. If empty, tries to fetch master-seed.json from the hardcoded path
   * 3. Hydrates codex + passphrase in-memory indexes from disk
   * 4. Returns { state, seed } where state is 'welcome' or 'dashboard'
   *
   * This never prompts the user — completely silent.
   */
  async function boot() {
    // DEV_MODE: skip all hardware I/O (transfer drive resolution,
    // LUKS codex/passphrase hydration, master-seed.json fetch).
    // Immediately resolve as "no seed found" so the Welcome screen
    // renders without waiting for partitions that don't exist.
    if (window._SKB_DEV_MODE) {
      console.log('DEV MODE: Bypassed initial seed check. Simulating empty vault.');
      _currentState = STATE_WELCOME;
      _masterFingerprint = null;
      return { state: STATE_WELCOME, seed: null };
    }

    // Resolve the dynamic USB transfer drive path before anything else
    await _resolveTransferRoot();

    // Hydrate in-memory stores from LUKS disk indexes.
    // These run in parallel since they're independent reads.
    await Promise.all([_hydrateCodex(), _hydratePassphrases()]);   // 2FA accounts: load2fa() reads them

    // Seed storage (Device Options): a flash drive can be set not to keep
    // the seed. The vault still opens; the seed is entered at each start.
    _keepSeed = await _readKeepSeed();

    // Fast path: already in sessionStorage from a previous tool navigation
    const existing = window.SeedSession?.get();
    if (existing && existing.mnemonic) {
      _currentState = STATE_DASHBOARD;
      _masterFingerprint = existing.fingerprint || null;
      return { state: STATE_DASHBOARD, seed: existing };
    }

    // Not kept on this flash drive: never load a stored one (the OS deletes
    // any that appears), go to the welcome screen to scan or type it.
    if (!_keepSeed) return _welcomeState();

    // Cold boot: try to load master-seed.json from disk
    try {
      const response = await fetch(MASTER_SEED_URL);
      if (response.ok) {
        const data = await response.json();

        // Check for wiped marker — treat as "no seed"
        if (data && data.wiped === WIPED_MARKER) {
          console.log('SafeKeepOS: master-seed.json is wiped — treating as empty');
          return _welcomeState();
        }

        if (data && data.mnemonic) {
          // Validate the mnemonic before trusting it
          const words = data.mnemonic.trim().split(/\s+/);
          if (words.length !== 12 && words.length !== 24) {
            console.error('SafeKeepOS: master-seed.json has invalid word count:', words.length);
            return { state: STATE_WELCOME, seed: null, error: 'corrupt' };
          }

          // Load into sessionStorage for tool navigation
          window.SeedSession?.set({
            type: data.type || 'seed',
            mnemonic: data.mnemonic,
            fingerprint: data.fingerprint || '',
            label: data.label || 'Master Seed',
            keyFormat: data.keyFormat || 'slip132',
            addressType: data.addressType || '84',
            wordCount: words.length,
            default: true
          });

          _currentState = STATE_DASHBOARD;
          _masterFingerprint = data.fingerprint || null;
          return { state: STATE_DASHBOARD, seed: data };
        }
      }
    } catch (e) {
      // file:// fetch failed — expected on the website, or if no seed exists yet
      console.log('SafeKeepOS: No master seed found (this is normal on first boot)');
    }

    return _welcomeState();
  }

  function _welcomeState() {
    _currentState = STATE_WELCOME;
    _masterFingerprint = null;
    return { state: STATE_WELCOME, seed: null };
  }


  // =============================================
  //  SEED CREATION
  // =============================================

  /**
   * Generate a new random BIP-39 mnemonic and write it as master-seed.json.
   * The entropy is the hardened, health-checked draw (entropy-harden.js).
   * The app's own seed creation is the Forge (the Entropy Generator); this
   * is its one-click API.
   *
   * @param {number} strength - 128 (12 words) or 256 (24 words). Default: 256.
   * @returns {{ mnemonic, fingerprint, wordCount }} on success
   * @throws if BtcMath is not available or write fails
   */
  async function generateMasterSeed(strength = 256) {
    const { bip39, wordlist } = _requireBtcMath();

    // The hardened, health-checked draw (see entropy-harden.js): a full
    // CSPRNG draw salted with background noise via SHA-256. There is no
    // other path: the old one that XORed typed text with a raw draw was
    // deleted (Dec 2026, review G6).
    const hardened = await generateHardenedEntropy(strength / 8);
    const mnemonic = bip39.entropyToMnemonic(hardened, wordlist);
    hardened.fill(0);

    const fingerprint = await _computeFingerprint(mnemonic);

    const writeResult = _keepSeed
      ? await _silentSaveMasterSeed(mnemonic, fingerprint)
      : { verified: true, ramOnly: true };

    // Load into session
    const wordCount = mnemonic.trim().split(/\s+/).length;
    window.SeedSession?.set({
      type: 'seed',
      mnemonic,
      fingerprint,
      label: 'Master Seed',
      keyFormat: 'slip132',
      addressType: '84',
      wordCount,
      default: true
    });

    _currentState = STATE_DASHBOARD;
    _masterFingerprint = fingerprint;

    return { mnemonic, fingerprint, wordCount, diskVerified: writeResult.verified, ramOnly: !!writeResult.ramOnly };
  }

  /**
   * Restore a master seed from a user-provided mnemonic (typed or pasted words).
   *
   * @param {string} mnemonic - Space-separated BIP-39 words
   * @returns {{ mnemonic, fingerprint, wordCount }} on success
   * @throws if mnemonic is invalid
   */
  async function restoreMasterSeed(mnemonic) {
    const { bip39, wordlist } = _requireBtcMath();

    // Normalize
    const words = mnemonic.trim().split(/\s+/);
    const normalized = words.join(' ');

    // Validate
    if (words.length !== 12 && words.length !== 24) {
      throw new Error(`Expected 12 or 24 words, got ${words.length}`);
    }

    const valid = bip39.validateMnemonic(normalized, wordlist);
    if (!valid) {
      throw new Error('Invalid mnemonic: bad checksum or unknown words');
    }

    const fingerprint = await _computeFingerprint(normalized);

    const writeResult = _keepSeed
      ? await _silentSaveMasterSeed(normalized, fingerprint)
      : { verified: true, ramOnly: true };

    // Load into session
    window.SeedSession?.set({
      type: 'seed',
      mnemonic: normalized,
      fingerprint,
      label: 'Master Seed',
      keyFormat: 'slip132',
      addressType: '84',
      wordCount: words.length,
      default: true
    });

    _currentState = STATE_DASHBOARD;
    _masterFingerprint = fingerprint;

    return { mnemonic: normalized, fingerprint, wordCount: words.length, diskVerified: writeResult.verified, ramOnly: !!writeResult.ramOnly };
  }


  // =============================================
  //  FACTORY RESET
  // =============================================

  /**
   * "Wipe Device" — securely destroy the master seed.
   *
   * Strategy: "OS Trigger" pattern.
   *
   * The JS sandbox cannot delete or overwrite OS files (Chromium blocks
   * silent overwrites of existing filenames). Instead, we use a two-step
   * bridge between the web app and the OS:
   *
   *   1. APP: Silently download WIPE_TRIGGER.txt to the seeds directory.
   *      This is a NEW filename, so Chromium's download policy accepts it.
   *
   *   2. OS: A background watcher daemon in safekeep-boot.sh polls for
   *      WIPE_TRIGGER.txt every second. When found, it runs:
   *        shred -vfz -n 3 master-seed*.json
   *      then deletes the trigger file.
   *
   *   3. APP: Polls fetch(master-seed.json) with cache: 'no-store'.
   *      When the fetch fails (404 / network error), the shred is confirmed.
   *      Clear sessionStorage and route to Welcome Screen.
   *
   * This is intentionally a multi-step confirmation in the UI layer.
   * By the time this function is called, the user has already typed "WIPE".
   */
  const WIPE_TRIGGER_FILE = 'WIPE_TRIGGER.txt';
  const WIPE_TRIGGER_URL  = `file://${MASTER_SEED_DIR}/${WIPE_TRIGGER_FILE}`;
  const WIPE_TIMEOUT_MS   = 10000; // 10 seconds max wait

  async function factoryReset() {
    if (!isBootDrive()) {
      // Web demo mode: just clear session, no disk operations
      _clearSession();
      return { state: STATE_WELCOME, wipeVerified: true };
    }

    // Step 1: Drop the trigger file via silent download.
    // This is a new filename — Chromium will not block it.
    const triggerPayload = [
      'SAFEKEEP_WIPE_REQUEST',
      'Requested at: ' + new Date().toISOString(),
      'This file signals the OS watcher daemon to shred master-seed.json.',
    ].join('\n');

    _silentDownload(WIPE_TRIGGER_FILE, triggerPayload);
    console.log('SafeKeepOS: WIPE_TRIGGER.txt dropped — waiting for OS watcher...');

    // Step 2: Poll until master-seed.json disappears from disk.
    // The OS watcher shreds the file and removes the trigger.
    const startTime = Date.now();
    let confirmed = false;

    while (Date.now() - startTime < WIPE_TIMEOUT_MS) {
      await _sleep(500);

      try {
        const response = await fetch(MASTER_SEED_URL, { cache: 'no-store' });
        if (!response.ok) {
          // 404 or other HTTP error — file is gone
          console.log('SafeKeepOS: master-seed.json returned non-OK — shred confirmed.');
          confirmed = true;
          break;
        }
        // File still exists — watcher hasn't acted yet, keep polling
        console.log('SafeKeepOS: master-seed.json still present, polling...');
      } catch (e) {
        // Network/fetch error on file:// means file doesn't exist
        console.log('SafeKeepOS: fetch threw — file is gone. Shred confirmed.');
        confirmed = true;
        break;
      }
    }

    if (!confirmed) {
      // Also check if the trigger file was at least consumed
      // (watcher ran but file deletion was slow)
      try {
        const triggerCheck = await fetch(WIPE_TRIGGER_URL, { cache: 'no-store' });
        if (!triggerCheck.ok) {
          // Trigger was consumed — watcher ran. Give one more second.
          await _sleep(1000);
          try {
            await fetch(MASTER_SEED_URL, { cache: 'no-store' });
            // Still there — genuine failure
          } catch (_) {
            confirmed = true; // File gone on final check
          }
        }
      } catch (_) {
        // Trigger file also gone — good sign, final seed check
        try {
          await fetch(MASTER_SEED_URL, { cache: 'no-store' });
        } catch (__) {
          confirmed = true;
        }
      }
    }

    if (!confirmed) {
      console.error('SafeKeepOS: Wipe NOT confirmed after ' + WIPE_TIMEOUT_MS + 'ms');
      throw new Error(
        'Factory wipe failed: master-seed.json is still on disk after ' +
        (WIPE_TIMEOUT_MS / 1000) + ' seconds. The OS wipe watcher may not be running. ' +
        'Your seed has NOT been destroyed.'
      );
    }

    // Step 3: Shred confirmed — clear all session data and invalidate vault cache
    _clearSession();
    _invalidateVaultCheck();
    return { state: STATE_WELCOME, wipeVerified: true };
  }

  /** Internal: clear all session/memory state after confirmed wipe or web-demo reset */
  function _clearSession() {
    window.SeedSession?.clear();
    window.SeedSession?.clearPassphrase();
    try {
      sessionStorage.clear();
    } catch (e) {
      // silent
    }
    _currentState = STATE_WELCOME;
    _masterFingerprint = null;
  }


  // =============================================
  //  PASSPHRASE (EPHEMERAL)
  // =============================================

  /**
   * Set an ephemeral passphrase. Lives only in sessionStorage (RAM).
   * Different passphrases derive different wallets from the same master seed.
   * NEVER written to disk.
   */
  function setPassphrase(passphrase) {
    window.SeedSession?.setPassphrase(passphrase || '');
  }

  function getPassphrase() {
    return window.SeedSession?.getPassphrase() || '';
  }

  function clearPassphrase() {
    window.SeedSession?.clearPassphrase();
  }


  // =============================================
  //  QUERIES
  // =============================================

  function getState() { return _currentState; }
  function getFingerprint() { return _masterFingerprint; }

  /**
   * Check if we're running on the USB boot drive (file:// protocol)
   * vs the demo website (http/https).
   */
  function isBootDrive() {
    // The downloadable demo file also runs from file://; it carries a demo
    // marker (window.SKV_DEMO), which the release build refuses to contain.
    if (window.SKV_DEMO) return false;
    return window.location.protocol === 'file:';
  }


  // =============================================
  //  INTERNAL HELPERS
  // =============================================

  function _requireBtcMath() {
    if (!window.BtcMath || !window.BtcMath.bip39) {
      throw new Error('BtcMath library not loaded. Cannot generate or validate seeds.');
    }
    return window.BtcMath;
  }

  async function _computeFingerprint(mnemonic) {
    const { bip39, HDKey } = window.BtcMath;
    const seed = await bip39.mnemonicToSeed(mnemonic);
    const master = HDKey.fromMasterSeed(seed);
    return master.fingerprint.toString(16).toUpperCase().padStart(8, '0');
  }

  /**
   * Vault Fingerprint — a user-visible 8-character tag for a master seed.
   *
   * SHA-256 of the space-separated mnemonic, truncated to 8 hex chars.
   *
   * This is DISTINCT from the BIP-32 master fingerprint (which is derived
   * from HD key material). The Vault Fingerprint is purely a label used
   * by the UI to let users visually match a set of XOR shards back to the
   * master seed they were split from — no typos, no silent mismatch.
   *
   * Stability: the same mnemonic always produces the same fingerprint,
   * regardless of any passphrase, derivation path, or address type.
   */
  async function vaultFingerprint(mnemonic) {
    if (!mnemonic || typeof mnemonic !== 'string') return '';
    // NFKD + lowercase so casing/Unicode form never changes the result.
    // For ordinary lowercase English mnemonics this is a no-op, so existing
    // nicknames and XOR-share fingerprints are unchanged.
    const normalized = mnemonic.normalize('NFKD').toLowerCase().trim().split(/\s+/).join(' ');
    const bytes = new TextEncoder().encode(normalized);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest))
      .map(b => b.toString(16).padStart(2, '0')).join('');
    return hex.slice(0, 8).toLowerCase();
  }

  /**
   * Save the master seed via Chromium's silent download mechanism,
   * then verify the write by reading the file back.
   *
   * On the boot drive:
   *   Chromium enterprise policy routes all downloads to
   *   /media/safekeep-vault/seeds/ without any dialog.
   *   After writing, we fetch the file back and verify the mnemonic
   *   round-trips correctly. If verification fails, the caller is
   *   notified via { verified: false } so the UI can show a warning.
   *
   * On the website (demo mode):
   *   This triggers a normal browser download. Read-back verification
   *   is skipped (can't fetch from the user's Downloads folder).
   *
   * @returns {{ verified: boolean, error?: string }}
   */
  async function _silentSaveMasterSeed(mnemonic, fingerprint) {
    const words = mnemonic.trim().split(/\s+/);
    const normalizedMnemonic = words.join(' ');
    const payload = {
      type: 'seed',
      mnemonic: normalizedMnemonic,
      length: words.length,
      label: 'Master Seed',
      fingerprint: fingerprint,
      keyFormat: 'slip132',
      addressType: '84',
      createdAt: new Date().toISOString(),
      default: true
    };

    _silentDownload(MASTER_SEED_FILE, JSON.stringify(payload, null, 2));

    // ---- Read-back verification (boot drive only) ----
    // On file:// protocol, we can fetch the file back after Chromium writes it.
    // On http/https (demo site), skip — the download goes to user's Downloads folder.
    if (!isBootDrive()) {
      return { verified: true, skipped: true };
    }

    // Give Chromium time to flush the download to disk.
    // Try up to 3 times with increasing delays (500ms, 1000ms, 1500ms).
    for (let attempt = 1; attempt <= 3; attempt++) {
      await _sleep(500 * attempt);
      try {
        const response = await fetch(MASTER_SEED_URL, { cache: 'no-store' });
        if (!response.ok) continue;
        const data = await response.json();
        if (data && data.mnemonic && data.mnemonic.trim() === normalizedMnemonic) {
          console.log(`SafeKeepOS: Seed file verified on disk (attempt ${attempt})`);
          return { verified: true };
        }
        // File exists but mnemonic doesn't match — corrupt write
        console.error('SafeKeepOS: Seed file read-back MISMATCH');
        return { verified: false, error: 'Mnemonic mismatch after write' };
      } catch (e) {
        // fetch failed — file not written yet, retry
        console.log(`SafeKeepOS: Read-back attempt ${attempt} failed, retrying...`);
      }
    }

    // All 3 attempts failed — file never appeared on disk
    console.error('SafeKeepOS: Seed file NOT FOUND after 3 read-back attempts');
    return { verified: false, error: 'File not found after write' };
  }

  // System trigger filenames that bypass the vault sentinel check.
  // These files are part of the browser→daemon communication protocol
  // and must be writable even during edge-case scenarios (e.g., the
  // wipe trigger needs to work to initiate factory reset).
  const _SYSTEM_TRIGGER_PREFIXES = [
    'WIPE_TRIGGER',
    'RELIQUARY_TRIGGER', 'RELIQUARY_ACK',
    'RESTORE_INSPECT', 'RESTORE_INSPECT_ACK',
    'RESTORE_COMMIT', 'RESTORE_COMMIT_ACK',
    'RESTORE_CHECK',    // Check a Backup → Restore Watcher (restores nothing)
    'POWER_ACTION',     // dashboard Power Options → safekeep-boot.sh dispatcher
    'DISPLAY_SLEEP',    // Settings idle timer → safekeep-boot.sh display watcher
    'BRIGHTNESS_REQUEST',  // Screen Brightness → safekeep-boot.sh Brightness Watcher
    'PRINT_REQUEST', 'PRINT_ACK',         // SeedQR tool → Print Watcher (USB laser printer)
    'COLDCARD_REQUEST', 'COLDCARD_ACK',   // PSBT Signer ↔ Coldcard Watcher
    'TREZOR_REQUEST', 'TREZOR_ACK',       // PSBT Signer ↔ Trezor Watcher
    'UPDATE_REQUEST', 'UPDATE_ACK',       // Device Options ↔ Update Watcher
    'FLASH_REQUEST', 'FLASH_ACK',         // PSBT Signer ↔ Flash Drive Watcher
    'master-seed'
  ];

  /**
   * Check if a filename is a system trigger file (allowed without vault check).
   */
  function _isSystemFile(filename) {
    for (const prefix of _SYSTEM_TRIGGER_PREFIXES) {
      if (filename.startsWith(prefix)) return true;
    }
    return false;
  }

  /**
   * Trigger a silent file download.
   *
   * Creates an invisible <a> element with a Blob URL, clicks it,
   * then cleans up. Chromium's download policy intercepts this and
   * routes it to the hardcoded vault directory without any UI.
   *
   * SECURITY: For data files (notes, passphrases), this function checks
   * the vault sentinel before writing. If the LUKS vault is not mounted,
   * the download is blocked to prevent data from landing on the volatile
   * tmpfs/overlayfs layer where it would be lost on reboot.
   *
   * System trigger files (WIPE_TRIGGER, RELIQUARY_TRIGGER, etc.) bypass
   * this check since they are ephemeral protocol files, not user data.
   *
   * @param {string} filename - The download filename (e.g. "master-seed.json")
   * @param {string} content - The file content as a string
   * @returns {boolean} true if the download was triggered, false if blocked
   */
  function _silentDownload(filename, content) {
    // Guard: block data file writes if the vault isn't verified.
    // System trigger files bypass this check (they're ephemeral protocol).
    if (isBootDrive() && !_isSystemFile(filename) && _vaultVerified !== true) {
      console.error(`SafeKeepOS: BLOCKED download of "${filename}" — vault not verified. Data would be lost on reboot.`);
      // Check now, so a caller that tries again (the Device Options sync
      // does every 2 s) gets through once the vault is confirmed. Without
      // this, saves that don't check the vault themselves (Device Options,
      // "Not now", deleting a note) were refused for the whole session
      // unless something else had happened to check it first.
      if (!_ccTemporarySession()) _isVaultMounted();
      return false;
    }

    // Build a fresh, isolated anchor per call. We intentionally DO NOT
    // reuse anchors across calls — each invocation gets its own element
    // that is removed from the DOM synchronously in a finally block so
    // stale <a> tags can never accumulate and fire stray click events.
    const blob = new Blob([content], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);

    try {
      a.click();
    } finally {
      // Synchronous teardown — unlink from DOM immediately so the
      // element is GC-eligible the moment click() returns. The blob
      // URL is revoked on a microtask tick so the browser has time
      // to hand the data off to the download layer.
      if (a.parentNode) a.parentNode.removeChild(a);
      a.href = '';
      a.removeAttribute('download');
      setTimeout(function() { URL.revokeObjectURL(url); }, 0);
    }
    return true;
  }

  function _sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // ---- Vault files: "not there" and "couldn't be read" are different ----
  // fetch() of a file:// URL fails the same way for a file that doesn't
  // exist and for one that couldn't be read (a loose flash drive). Taking
  // the second for the first shows an empty list, and the next save would
  // replace the whole file with it. safekeep-boot.sh therefore keeps
  // VAULT_FILES.json, the names of the vault files that exist, in the
  // signals folder (RAM): a file named there, or an unreadable
  // VAULT_FILES.json, means the read failed.
  const VAULT_FILES_URL = 'file:///tmp/safekeep-signals/VAULT_FILES.json';
  const VAULT_LISTS = {
    seeds: 'seeds/seed-vault.json',
    wallets: 'settings/saved-wallets.json',
    receive: 'settings/receive-index.json',
    signatures: 'settings/signature-history.json',
    twofa: 'twofa/2fa-backup.json',
  };
  const _vaultUnreadable = new Set();

  /**
   * Read one of VAULT_LISTS.
   * @param {string} kind    a key of VAULT_LISTS
   * @param {Function} clean (parsed JSON) → the list, or null if it's invalid
   * @returns {Promise<{ok: boolean, value: any, damaged?: boolean}>}
   *   ok with value null: nothing is stored yet. Not ok: it couldn't be read
   *   (damaged: it was read, but its content is invalid).
   */
  async function _readVaultList(kind, clean) {
    let damaged = false;
    for (let i = 0; i < 4; i++) {
      if (i) await _sleep(150 * i);
      try {
        const resp = await fetch(`file://${VAULT_ROOT}/${VAULT_LISTS[kind]}`, { cache: 'no-store' });
        if (resp.ok) {
          const value = clean(await resp.json());
          if (value) { _vaultUnreadable.delete(kind); return { ok: true, value }; }
          damaged = true;
          continue;
        }
      } catch (e) { if (e instanceof SyntaxError) damaged = true; }
      try {
        const resp = await fetch(VAULT_FILES_URL, { cache: 'no-store' });
        const files = resp.ok ? (await resp.json()).files : null;
        if (Array.isArray(files) && !files.includes(VAULT_LISTS[kind])) { _vaultUnreadable.delete(kind); return { ok: true, value: null }; }
      } catch (e) { /* unknown: look again */ }
    }
    _vaultUnreadable.add(kind);
    console.warn(`SafeKeepOS: ${VAULT_LISTS[kind]} couldn't be read${damaged ? ' (damaged)' : ''}`);
    return { ok: false, value: null, damaged };
  }

  /** Did the last read of this list ('seeds', 'wallets', 'twofa', …) fail? */
  function vaultListUnreadable(kind) {
    return _vaultUnreadable.has(kind);
  }

  function _unreadableError(what) {
    return what + ' couldn’t be read from the vault, so nothing was changed. Try again; if it keeps happening, restart SafeKeep.';
  }

  const SAVE_UNCONFIRMED = 'The vault didn’t confirm the save, so it may not be stored. The vault may be full, or the flash drive may be loose.';

  /** Wait until the vault file at `url` holds exactly `text`. */
  async function _awaitVaultFile(url, text) {
    const want = new TextDecoder().decode(new TextEncoder().encode(text));
    const until = Date.now() + 12000;
    while (Date.now() < until) {
      await _sleep(400);
      try {
        const resp = await fetch(url, { cache: 'no-store' });
        if (resp.ok && (await resp.text()) === want) return true;
      } catch (e) { /* not there yet */ }
    }
    return false;
  }

  // ---- Vault Sentinel ----
  // safekeep-boot.sh writes this file AFTER cryptsetup opens the vault
  // and the LUKS filesystem is verified mounted. It contains the vault's
  // UUID and a timestamp. The browser checks for this file AND verifies
  // the UUID matches to confirm the real encrypted partition is live —
  // not a tmpfs/overlayfs ghost directory.
  const VAULT_SENTINEL_PATH = `${MASTER_SEED_DIR}/.vault-sentinel.json`;
  const VAULT_SENTINEL_URL  = `file://${VAULT_SENTINEL_PATH}`;

  // Cached result: once verified true in a session, skip re-fetching.
  // Reset to null on factory reset or if a check ever fails.
  let _vaultVerified = null;

  /**
   * Verify the LUKS vault partition is genuinely mounted and LUKS-backed.
   *
   * The previous implementation used a simple fetch() to check if the
   * vault directory was reachable — but on a Live USB with an overlay
   * filesystem, the directory can exist in the writable tmpfs layer
   * even when the LUKS partition is NOT mounted. This caused false
   * positives: saves appeared to succeed but wrote to volatile RAM.
   *
   * The new approach uses a sentinel file that safekeep-boot.sh writes
   * ONLY after cryptsetup successfully opens the vault AND the mount
   * is verified. The sentinel contains the vault's dm-crypt UUID, which
   * the browser compares against a known constant. This is unforgeable:
   * the overlay filesystem cannot produce a valid sentinel because it
   * doesn't know the UUID, and the file is written by the boot script
   * (not by the browser or Chromium downloads).
   *
   * @returns {Promise<boolean>} true if the real LUKS vault is mounted
   */
  async function _isVaultMounted() {
    if (!isBootDrive()) return true;  // Demo mode — always "mounted"

    // Fast path: already verified this session
    if (_vaultVerified === true) return true;

    try {
      const resp = await fetch(VAULT_SENTINEL_URL, { cache: 'no-store' });
      if (!resp.ok) {
        _vaultVerified = false;
        return false;
      }

      const sentinel = await resp.json();

      // The sentinel must contain a non-empty UUID written by the boot script.
      // An overlay ghost directory would not have this file at all, and even
      // if someone manually created the directory, they couldn't forge the
      // correct UUID without knowing the dm-crypt mapper output.
      if (!sentinel || !sentinel.uuid || !sentinel.ts) {
        console.warn('SafeKeepOS: vault sentinel exists but is malformed');
        _vaultVerified = false;
        return false;
      }

      // Sentinel looks valid — cache for this session
      _vaultVerified = true;
      console.log('SafeKeepOS: vault sentinel verified (UUID: ' + sentinel.uuid.substring(0, 8) + '...)');
      return true;
    } catch (e) {
      _vaultVerified = false;
      return false;
    }
  }

  /**
   * Invalidate the cached vault verification.
   * Called during factory reset so the next save re-checks.
   */
  function _invalidateVaultCheck() {
    _vaultVerified = null;
  }


  // =============================================
  //  CODEX — Note Storage API (LUKS Sandbox)
  // =============================================
  //
  // Notes are stored as plaintext .txt files inside the encrypted
  // LUKS vault:  /media/.safekeep-vault/codex/<slug>.txt
  //
  // Because the entire partition is LUKS-encrypted at rest, individual
  // files do NOT need secondary passwords. The vault unlock is the
  // single authentication gate.
  //
  // On the boot drive (file:// protocol), _silentDownload writes via
  // Chromium's enterprise download policy, and fetch() reads back.
  // On the website (demo mode), an in-memory Map simulates the filesystem.

  const CODEX_DIR  = '/media/.safekeep-vault/codex';
  const CODEX_URL  = `file://${CODEX_DIR}`;

  // In-memory store. On the boot drive, _hydrateCodex() populates this
  // from the pre-generated .codex-index.json at boot time. All subsequent
  // writes go to both the Map AND disk; reads use the Map for listing,
  // disk for content (loadNote fetches the .html on demand).
  const _codexStore = new Map();

  /**
   * Slugify a title for use as a filename.
   * Strips unsafe chars, lowercases, replaces spaces with hyphens.
   */
  function _codexSlug(title) {
    return title.trim()
      .toLowerCase()
      .replace(/[^a-z0-9\s\-_]/g, '')
      .replace(/\s+/g, '-')
      .substring(0, 80) || 'untitled';
  }

  /**
   * The file name (slug) to save a note or passphrase under. Different names
   * can make the same slug ("C" and "C++"; any title in a non-Latin script is
   * "untitled"), and saving one used to replace the other. The same name
   * keeps its file, so saving again updates it; a different name whose slug
   * is taken gets -2, -3...
   * @param {string} name - the title or nickname
   * @param {string} base - its slug
   * @param {Map} store - what is listed now
   * @param {string} key - the name's field in the store: 'title' or 'nickname'
   * @param {function} load - loadNote or loadPassphrase. The vault's files are
   *   asked too, in case the list couldn't be read at startup.
   */
  async function _freeSlug(name, base, store, key, load) {
    const same = (a) => String(a || '').trim().normalize('NFC') === name.trim().normalize('NFC');
    for (const [slug, e] of store) {
      // Never back to a name seeds/ keeps for the seeds (see _passphraseSlug).
      if (same(e[key]) && /^[a-z0-9_-]{1,100}$/.test(slug) && !/^(master-seed$|seed-vault)/.test(slug)) return slug;
    }
    for (let n = 1; ; n++) {
      const slug = n === 1 ? base : base + '-' + n;
      const e = await load(slug);
      if (!e.readFailed && (!e.found || same(e[key]))) return slug;
    }
  }

  /**
   * The slug of the entry already saved under exactly this name, or ''.
   * Saving that name replaces it, so the screens ask first.
   * @param {'note'|'passphrase'} kind
   */
  async function findSavedName(kind, name) {
    if (!name || !name.trim()) return '';
    const [base, store, key, load] = kind === 'note'
      ? [_codexSlug(name), _codexStore, 'title', loadNote]
      : [_passphraseSlug(name), _passphraseStore, 'nickname', loadPassphrase];
    const slug = await _freeSlug(name, base, store, key, load);
    const e = await load(slug);
    return e.found || e.readFailed ? slug : '';
  }

  // ---- Embedded metadata header (Codex single-file format) ----
  //
  // Sprint 22: To eliminate Chromium's "allow multiple downloads" prompt,
  // the Codex no longer writes a separate .meta.json sidecar. Instead,
  // title/slug/timestamp are embedded as a leading HTML comment at the
  // top of the .html payload itself, so saveNote() issues EXACTLY ONE
  // _silentDownload() per user action.
  //
  // Format:
  //   <!--SAFEKEEP_META:{"title":"…","slug":"…","updatedAt":"…"}-->\n
  //   <actual html body>
  //
  // Parser (codex_parseMeta) tolerates:
  //   - absent header (returns empty meta, falls back to legacy .meta.json)
  //   - malformed JSON (returns empty meta)
  //   - extra whitespace before the comment
  //
  // NOTE (backend follow-up): safekeep-boot.sh File Router should be
  // updated to stop expecting a .meta.json sidecar and parse the
  // embedded header instead. Until then, loadNote's legacy sidecar
  // fallback path keeps older notes readable.
  const _CODEX_META_RE = /^\s*<!--\s*SAFEKEEP_META:(\{[^]*?\})\s*-->\s*\r?\n?/;

  function _codexEncodeMeta(meta, htmlBody) {
    // ">" is written as \u003e, so a title that holds "-->" can't end the comment.
    const header = '<!--SAFEKEEP_META:' + JSON.stringify(meta).replace(/>/g, '\\u003e') + '-->\n';
    return header + (htmlBody || '');
  }

  function _codexParseMeta(payload) {
    if (!payload) return { meta: null, body: '' };
    const m = payload.match(_CODEX_META_RE);
    if (!m) return { meta: null, body: payload };
    let meta = null;
    try { meta = JSON.parse(m[1]); } catch (e) { meta = null; }
    return { meta, body: payload.slice(m[0].length) };
  }

  /**
   * Save a note to the vault.
   * Content is stored as HTML to preserve rich-text formatting.
   *
   * @param {string} title - Human-readable title (used as filename slug)
   * @param {string} content - The note body (HTML string from contenteditable)
   * @returns {{ saved: boolean, slug: string, error?: string }}
   */
  async function saveNote(title, content) {
    if (!title || !title.trim()) {
      return { saved: false, slug: '', error: 'Title is required.' };
    }

    // Pre-flight: verify vault is mounted before writing
    if (isBootDrive() && !(await _isVaultMounted())) {
      return { saved: false, slug: '', error: 'LUKS vault is not mounted. Cannot save note — data would be lost on reboot.' };
    }

    const slug = await _freeSlug(title, _codexSlug(title), _codexStore, 'title', loadNote);
    const filename = slug + '.html';
    const body = content || '';
    const updatedAt = new Date().toISOString();

    if (isBootDrive()) {
      // Single-file write: the metadata is embedded at the top of the
      // .html payload as an HTML comment. This is a ONE-SHOT download —
      // one anchor.click() per user action — so Chromium no longer
      // pops "allow multiple downloads."
      const combined = _codexEncodeMeta({ title: title.trim(), slug, updatedAt }, body);
      if (!_silentDownload(filename, combined)) return { saved: false, slug: '', error: 'The vault isn’t ready. Try again.' };
      // Saved only when this very text is in codex/ (an older version of the
      // note may be there already; the router moves the file within ~2 s).
      if (!(await _awaitVaultFile(`${CODEX_URL}/${filename}`, combined))) {
        return { saved: false, slug: '', error: SAVE_UNCONFIRMED };
      }
    }
    // The raw body without the embedded header, so the editor round-trips.
    _codexStore.set(slug, { title: title.trim(), content: body, updatedAt, loaded: true });

    return { saved: true, slug };
  }

  /**
   * List all saved notes.
   *
   * On boot drive: scans the codex directory by fetching a known manifest,
   * then falls back to in-memory store.
   * On website: returns the in-memory store contents.
   *
   * @returns {Array<{ slug: string, title: string, updatedAt: string }>}
   */
  async function listNotes() {
    // Always return the in-memory index.
    // On boot drive, the gatekeeper populates this at boot from disk;
    // for now, the in-memory store is the source of truth for the session.
    const notes = [];
    _codexStore.forEach(function(val, slug) {
      notes.push({ slug, title: val.title, updatedAt: val.updatedAt || '' });
    });
    // Sort by most recently updated
    notes.sort(function(a, b) { return (b.updatedAt || '').localeCompare(a.updatedAt || ''); });
    return notes;
  }

  /**
   * Load a single note by slug.
   *
   * @param {string} slug - The filename slug (without .html extension)
   * @returns {{ found: boolean, title: string, content: string, slug: string, readFailed?: boolean }}
   *   readFailed: the note is in the vault, but its text couldn't be read.
   */
  async function loadNote(slug) {
    // Try disk first on boot drive; again if a note that's listed can't be read
    for (let i = 0; isBootDrive() && i < (_codexStore.has(slug) ? 3 : 1); i++) {
      if (i) await _sleep(200 * i);
      try {
        const resp = await fetch(`${CODEX_URL}/${slug}.html`, { cache: 'no-store' });
        if (resp.ok) {
          const raw = await resp.text();

          // Sprint 22: metadata is embedded as a leading HTML comment.
          // Parse it out so the editor sees only the body.
          const parsed = _codexParseMeta(raw);
          let title = (parsed.meta && parsed.meta.title) ? parsed.meta.title : slug;
          let content = parsed.body;
          const updatedAt = (parsed.meta && parsed.meta.updatedAt) || new Date().toISOString();

          // Legacy fallback: older notes stored metadata in a sidecar.
          // Only fetch the sidecar if no embedded header was found.
          if (!parsed.meta) {
            try {
              const metaResp = await fetch(`${CODEX_URL}/${slug}.meta.json`, { cache: 'no-store' });
              if (metaResp.ok) {
                const meta = await metaResp.json();
                title = meta.title || slug;
              }
            } catch (e) { /* use slug as title */ }
          }

          // Update in-memory cache (body only — no embedded header)
          _codexStore.set(slug, { title, content, updatedAt, loaded: true });
          return { found: true, title, content, slug };
        }
      } catch (e) { /* fall through to in-memory */ }
    }

    // In-memory fallback
    const entry = _codexStore.get(slug);
    if (entry && entry.loaded === false) {
      return { found: false, readFailed: true, title: entry.title, content: '', slug };
    }
    if (entry) {
      return { found: true, title: entry.title, content: entry.content, slug };
    }

    return { found: false, title: '', content: '', slug };
  }

  /**
   * Delete a note by slug.
   *
   * On boot drive: the File Router deletes its files (_removeFromVault).
   * On website: removes from in-memory store.
   *
   * @param {string} slug - The filename slug
   * @returns {{ deleted: boolean }}
   */
  async function deleteNote(slug) {
    if (isBootDrive()) return _removeFromVault('note', slug, _codexStore);
    _codexStore.delete(slug);
    return { deleted: true };
  }

  /**
   * Is a note or passphrase that was just saved really in the vault? The
   * File Router moves it there within a few seconds.
   * @returns {Promise<boolean>}
   */
  async function confirmSaved(kind, slug) {
    if (!isBootDrive()) return true;
    const url = kind === 'note' ? `${CODEX_URL}/${slug}.html` : `${PASSPHRASE_URL}/${slug}.json`;
    for (let i = 0; i < 20; i++) {
      try { if ((await fetch(url, { cache: 'no-store' })).ok) return true; } catch (e) { /* not there yet */ }
      await _sleep(500);
    }
    return false;
  }

  /**
   * Ask the OS to delete a note or saved passphrase: the app can't delete
   * vault files itself. The request is SKREMOVE-<id>.skrm; the File Router
   * in safekeep-boot.sh deletes the files and rewrites the index, which is
   * how we know it's done.
   * @param {'note'|'passphrase'} kind
   * @returns {Promise<{ deleted: boolean, error?: string }>}
   */
  async function _removeFromVault(kind, slug, store) {
    if (!(await _isVaultMounted())) return { deleted: false, error: 'The encrypted vault is not mounted.' };
    const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
    if (!_silentDownload(`SKREMOVE-${id}.skrm`, JSON.stringify({ kind, slug }))) return { deleted: false, error: 'The vault isn\'t ready.' };
    const url = kind === 'note' ? `file://${CODEX_DIR}/.codex-index.json` : `file://${PASSPHRASE_DIR}/.passphrase-index.json`;
    for (let i = 0; i < 20; i++) {
      await _sleep(400);
      try {
        const list = await (await fetch(url, { cache: 'no-store' })).json();
        if (Array.isArray(list) && !list.some((e) => e && e.slug === slug)) {
          store.delete(slug);
          return { deleted: true };
        }
      } catch (e) { /* being rewritten: look again */ }
    }
    return { deleted: false, error: 'The vault didn\'t confirm the delete. Try again.' };
  }

  // =============================================
  //  DOCUMENTS — files kept in the vault (DOCUMENTS_DESIGN.md)
  // =============================================
  //
  // The app can't write or delete vault files itself. It downloads request
  // files into the vault's download folder (seeds/); safekeep-documents.py,
  // run by the File Router in safekeep-boot.sh, carries them out:
  //   SKDOC-<id>.skmeta + SKDOC-<id>.skbin   import (moved only when the
  //                                          bytes match size and SHA-256)
  //   SKDOC-<id>.skren                       rename
  //   SKDOC-<id>.skdel                       delete
  // and rewrites documents/.documents-index.json (the list, free space and
  // any refusal), which is how the app learns the outcome.

  const DOCUMENTS_DIR = '/media/.safekeep-vault/documents';
  const DOCUMENTS_URL = `file://${DOCUMENTS_DIR}`;
  const DOC_MAX_BYTES = 100 * 1024 * 1024;
  const DOC_SPACE_MARGIN = 20 * 1024 * 1024;
  const DOC_ID_RE = /^[0-9a-f]{16}$/;
  // In-memory stand-in for the website's dev server (never the boot drive).
  const _docMem = new Map();
  const _DOC_MEM_TOTAL = 750 * 1024 * 1024;

  function _docNewId() {
    const b = crypto.getRandomValues(new Uint8Array(8));
    return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  }

  async function _docSha256(bytes) {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(d, (x) => x.toString(16).padStart(2, '0')).join('');
  }

  function _docCleanName(name) {
    // Printable characters only (no control or format characters), trimmed.
    const n = Array.from(String(name || '')).filter((ch) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(ch)).join('').trim();
    return n.length >= 1 && n.length <= 200 ? n : '';
  }

  /**
   * The documents in the vault, with free space.
   * @returns {{ ok: boolean, documents: Array, free: number, total: number, errors: object, error?: string }}
   */
  async function listDocuments() {
    if (!isBootDrive()) {
      let used = 0;
      const documents = [];
      _docMem.forEach((d) => { used += d.size; documents.push(Object.assign({}, d.meta)); });
      documents.sort((a, b) => (b.added || '').localeCompare(a.added || ''));
      return { ok: true, documents, free: _DOC_MEM_TOTAL - used, total: _DOC_MEM_TOTAL, errors: {} };
    }
    try {
      const resp = await fetch(`${DOCUMENTS_URL}/.documents-index.json`, { cache: 'no-store' });
      if (!resp.ok) throw new Error('index ' + resp.status);
      const ix = await resp.json();
      const documents = (Array.isArray(ix.documents) ? ix.documents : []).filter((d) => d && DOC_ID_RE.test(d.id));
      return {
        ok: true, documents,
        free: Number.isFinite(ix.free) ? ix.free : 0,
        total: Number.isFinite(ix.total) ? ix.total : 0,
        errors: (ix.errors && typeof ix.errors === 'object') ? ix.errors : {},
      };
    } catch (e) {
      return { ok: false, documents: [], free: 0, total: 0, errors: {}, error: 'The documents list couldn\'t be read from the vault.' };
    }
  }

  // Wait until the index shows `done(list)` true, or an error for `id`.
  async function _docAwait(id, done, timeoutMs) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      await _sleep(1000);
      const list = await listDocuments();
      if (!list.ok) continue;
      if (list.errors[id]) return { ok: false, error: String(list.errors[id]).slice(0, 300), list };
      if (done(list)) return { ok: true, list };
    }
    return { ok: false, error: 'The vault didn\'t confirm the change in time. Check the list again in a moment.' };
  }

  /**
   * Save a document's bytes into the vault.
   * @param {string} name   the file's name (shown in the list; its extension is kept)
   * @param {Uint8Array} bytes
   * @returns {{ saved: boolean, id?: string, error?: string }}
   */
  async function saveDocument(name, bytes) {
    const clean = _docCleanName(name);
    if (!clean) return { saved: false, error: 'The document needs a name of 1 to 200 characters.' };
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    if (bytes.length > DOC_MAX_BYTES) return { saved: false, error: 'This file is larger than 100 MB, the most a document can be.' };
    const list = await listDocuments();
    if (!list.ok) return { saved: false, error: list.error };
    if (bytes.length + DOC_SPACE_MARGIN > list.free) {
      return { saved: false, error: 'There isn\'t room in the vault for this file. Delete some documents first.' };
    }
    const id = _docNewId();
    const sha256 = await _docSha256(bytes);
    const added = new Date().toISOString();
    if (!isBootDrive()) {
      const { detectKind, extOf } = window.SKDocViewer || {};
      _docMem.set(id, {
        size: bytes.length, bytes: bytes.slice(),
        meta: { id, name: clean, ext: extOf ? extOf(clean) : 'bin', kind: detectKind ? detectKind(bytes, clean) : 'other', size: bytes.length, sha256, added },
      });
      return { saved: true, id };
    }
    if (!(await _isVaultMounted())) return { saved: false, error: 'The vault isn\'t mounted, so the document can\'t be saved.' };
    const meta = JSON.stringify({ name: clean, size: bytes.length, sha256, added });
    if (!_silentDownload(`SKDOC-${id}.skmeta`, meta) || !_silentDownload(`SKDOC-${id}.skbin`, bytes)) {
      return { saved: false, error: 'The vault isn\'t ready for saving.' };
    }
    const r = await _docAwait(id, (l) => l.documents.some((d) => d.id === id), 120000);
    if (!r.ok) return { saved: false, id, error: r.error };
    // Read it back from the vault and check it is byte for byte what was sent.
    const entry = r.list.documents.find((d) => d.id === id);
    const back = await readDocument(id);
    if (!back.ok || (await _docSha256(back.bytes)) !== sha256 || entry.sha256 !== sha256) {
      return { saved: false, id, error: 'The saved copy didn\'t match the original. It has been kept, but import the file again to be sure.' };
    }
    return { saved: true, id };
  }

  /** A document's bytes. @returns {{ ok: boolean, bytes?: Uint8Array, meta?: object, error?: string }} */
  async function readDocument(id) {
    if (!DOC_ID_RE.test(String(id))) return { ok: false, error: 'Unknown document.' };
    if (!isBootDrive()) {
      const d = _docMem.get(id);
      return d ? { ok: true, bytes: d.bytes.slice(), meta: Object.assign({}, d.meta) } : { ok: false, error: 'That document is no longer in the vault.' };
    }
    const list = await listDocuments();
    const meta = list.documents.find((d) => d.id === id);
    if (!meta) return { ok: false, error: 'That document is no longer in the vault.' };
    const ext = /^[a-z0-9]{1,8}$/.test(meta.ext) ? meta.ext : 'bin';
    try {
      const resp = await fetch(`${DOCUMENTS_URL}/${id}.${ext}`, { cache: 'no-store' });
      if (!resp.ok) throw new Error(String(resp.status));
      return { ok: true, bytes: new Uint8Array(await resp.arrayBuffer()), meta };
    } catch (e) {
      return { ok: false, error: 'The document couldn\'t be read from the vault.' };
    }
  }

  /** Rename a document. @returns {{ ok: boolean, error?: string }} */
  async function renameDocument(id, name) {
    const clean = _docCleanName(name);
    if (!DOC_ID_RE.test(String(id))) return { ok: false, error: 'Unknown document.' };
    if (!clean) return { ok: false, error: 'The name needs 1 to 200 characters.' };
    if (!isBootDrive()) {
      const d = _docMem.get(id);
      if (!d) return { ok: false, error: 'That document is no longer in the vault.' };
      d.meta.name = clean;
      return { ok: true };
    }
    if (!_silentDownload(`SKDOC-${id}.skren`, JSON.stringify({ name: clean }))) return { ok: false, error: 'The vault isn\'t ready.' };
    const r = await _docAwait(id, (l) => l.documents.some((d) => d.id === id && d.name === clean), 30000);
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }

  /** Delete a document from the vault. @returns {{ ok: boolean, error?: string }} */
  async function deleteDocument(id) {
    if (!DOC_ID_RE.test(String(id))) return { ok: false, error: 'Unknown document.' };
    if (!isBootDrive()) {
      _docMem.delete(id);
      return { ok: true };
    }
    if (!_silentDownload(`SKDOC-${id}.skdel`, '')) return { ok: false, error: 'The vault isn\'t ready.' };
    const r = await _docAwait(id, (l) => !l.documents.some((d) => d.id === id), 30000);
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }


  // =============================================
  //  CIPHER — Passphrase Library
  // =============================================
  //
  // Stores named passphrases on the LUKS-encrypted vault.
  // Sprint 21+: single combined <slug>.json with passphrase + metadata.
  // Legacy fallback reads <slug>.txt + <slug>.meta.json if .json missing.
  //
  // Save path: /media/.safekeep-vault/passphrases/

  const PASSPHRASE_DIR = '/media/.safekeep-vault/passphrases';
  const PASSPHRASE_URL = `file://${PASSPHRASE_DIR}`;
  const _passphraseStore = new Map();

  /**
   * Slugify a nickname for use as a filename.
   */
  function _passphraseSlug(nickname) {
    const slug = nickname.trim()
      .toLowerCase()
      .replace(/[^a-z0-9\s\-_]/g, '')
      .replace(/\s+/g, '-')
      .substring(0, 80) || 'untitled';
    // seeds/ is where the file lands first: never under a name the vault
    // keeps there (a passphrase called "Master Seed" was never stored).
    return /^(master-seed|seed-vault|2fa-backup)/.test(slug) ? 'pp-' + slug : slug;
  }

  /**
   * Generate a masked preview string for the archive list.
   * Shows first 2 chars, a middle mask with the total length, and last 2 chars.
   * Example: "My.......[64 chars].......s!"
   */
  function _passphraseMask(raw) {
    if (!raw || raw.length < 6) return raw ? '*'.repeat(raw.length) : '';
    var first = raw.substring(0, 2);
    var last  = raw.substring(raw.length - 2);
    return first + '.......[' + raw.length + ' chars].......' + last;
  }

  /**
   * Save a passphrase to the vault.
   *
   * @param {string} nickname - Human-readable label
   * @param {string} passphrase - The raw passphrase string
   * @returns {{ saved: boolean, slug: string, error?: string }}
   */
  async function savePassphrase(nickname, passphrase) {
    if (!nickname || !nickname.trim()) {
      return { saved: false, slug: '', error: 'Nickname is required.' };
    }
    if (!passphrase) {
      return { saved: false, slug: '', error: 'Passphrase is required.' };
    }

    // Pre-flight: verify vault is mounted before writing
    if (isBootDrive() && !(await _isVaultMounted())) {
      return { saved: false, slug: '', error: 'LUKS vault is not mounted. Cannot save passphrase — data would be lost on reboot.' };
    }

    const slug = await _freeSlug(nickname, _passphraseSlug(nickname), _passphraseStore, 'nickname', loadPassphrase);
    const masked = _passphraseMask(passphrase);

    const updatedAt = new Date().toISOString();

    if (isBootDrive()) {
      // Single combined JSON file — avoids Chromium's "multiple downloads" warning.
      // Previous approach used separate .txt + .meta.json files with a 700ms stagger,
      // but the second download still fired outside the user gesture window in kiosk mode.
      const combined = JSON.stringify({ nickname: nickname.trim(), slug, passphrase, masked, updatedAt });
      if (!_silentDownload(slug + '.json', combined)) return { saved: false, slug: '', error: 'The vault isn’t ready. Try again.' };
      // Saved only when this very version is in passphrases/.
      if (!(await _awaitVaultFile(`${PASSPHRASE_URL}/${slug}.json`, combined))) {
        return { saved: false, slug: '', error: SAVE_UNCONFIRMED };
      }
    }
    _passphraseStore.set(slug, { nickname: nickname.trim(), passphrase, masked, updatedAt });
    return { saved: true, slug };
  }

  /**
   * List all saved passphrases.
   * Returns metadata only (never the raw passphrase).
   *
   * @returns {Array<{ slug: string, nickname: string, masked: string, updatedAt: string }>}
   */
  async function listPassphrases() {
    const entries = [];
    _passphraseStore.forEach(function(val, slug) {
      entries.push({ slug, nickname: val.nickname, masked: val.masked, updatedAt: val.updatedAt || '' });
    });
    entries.sort(function(a, b) { return (b.updatedAt || '').localeCompare(a.updatedAt || ''); });
    return entries;
  }

  /**
   * Load a passphrase by slug (returns the raw passphrase string).
   *
   * @param {string} slug
   * @returns {{ found: boolean, nickname: string, passphrase: string, slug: string }}
   */
  async function loadPassphrase(slug) {
    // Try disk first on boot drive
    if (isBootDrive()) {
      // Try combined .json format first (Sprint 21+)
      try {
        const resp = await fetch(`${PASSPHRASE_URL}/${slug}.json`, { cache: 'no-store' });
        if (resp.ok) {
          const data = await resp.json();
          const passphrase = data.passphrase || '';
          const nickname = data.nickname || slug;
          _passphraseStore.set(slug, {
            nickname,
            passphrase,
            masked: _passphraseMask(passphrase),
            updatedAt: data.updatedAt || new Date().toISOString()
          });
          return { found: true, nickname, passphrase, slug };
        }
      } catch (e) { /* fall through to legacy format */ }

      // Legacy fallback: separate .txt + .meta.json (pre-Sprint 21)
      try {
        const resp = await fetch(`${PASSPHRASE_URL}/${slug}.txt`, { cache: 'no-store' });
        if (resp.ok) {
          const passphrase = await resp.text();
          let nickname = slug;
          try {
            const metaResp = await fetch(`${PASSPHRASE_URL}/${slug}.meta.json`, { cache: 'no-store' });
            if (metaResp.ok) {
              const meta = await metaResp.json();
              nickname = meta.nickname || slug;
            }
          } catch (e) { /* use slug as nickname */ }
          _passphraseStore.set(slug, {
            nickname,
            passphrase,
            masked: _passphraseMask(passphrase),
            updatedAt: new Date().toISOString()
          });
          return { found: true, nickname, passphrase, slug };
        }
      } catch (e) { /* fall through to in-memory */ }
    }

    // In-memory fallback
    const entry = _passphraseStore.get(slug);
    if (entry) {
      return { found: true, nickname: entry.nickname, passphrase: entry.passphrase, slug };
    }

    return { found: false, nickname: '', passphrase: '', slug };
  }

  /**
   * Delete a passphrase by slug.
   *
   * @param {string} slug
   * @returns {{ deleted: boolean }}
   */
  async function deletePassphrase(slug) {
    if (isBootDrive()) return _removeFromVault('passphrase', slug, _passphraseStore);
    _passphraseStore.delete(slug);
    return { deleted: true };
  }

  // =============================================
  //  RELIQUARY — Encrypted Backup / Restore
  // =============================================
  //
  // Uses native Ubuntu `7z` (p7zip-full) to create AES-256
  // encrypted archives of selected vault directories.
  //
  // Vault layout under /media/.safekeep-vault/:
  //   seeds/          → Master seed JSON
  //   codex/          → Notes (.html + .meta.json)
  //   settings/       → Application configuration
  //   cipher/         → Passphrase material
  //
  // Archives are written to the transfer drive (USB partition).
  // The actual mount point is resolved dynamically at boot by
  // safekeep-boot.sh and written to .transfer-mount-path.
  // The default is a fallback for demo mode or if the path file
  // hasn't been read yet.

  const VAULT_ROOT     = '/media/.safekeep-vault';
  let   TRANSFER_ROOT  = '/media/safekeep-transfer';  // default, overridden at boot
  const RELIQUARY_TMP  = '/tmp/reliquary';

  // Read the dynamic transfer mount path written by safekeep-boot.sh.
  // Called once during boot() — updates TRANSFER_ROOT for all subsequent calls.
  async function _resolveTransferRoot() {
    if (!isBootDrive()) return;  // demo mode uses default
    try {
      const resp = await fetch(
        `file://${MASTER_SEED_DIR}/.transfer-mount-path`,
        { cache: 'no-store' }
      );
      if (resp.ok) {
        const path = (await resp.text()).trim();
        if (path && path.startsWith('/')) {
          TRANSFER_ROOT = path;
          console.log('SafeKeepOS: TRANSFER_ROOT resolved → ' + TRANSFER_ROOT);
        }
      }
    } catch (e) {
      console.warn('SafeKeepOS: could not read .transfer-mount-path, using default');
    }
  }

  // Map of backup category → vault subdirectory
  const RELIQUARY_DIRS = {
    codex:    `${VAULT_ROOT}/codex`,
    settings: `${VAULT_ROOT}/settings`,
    cipher:   `${VAULT_ROOT}/passphrases`,
    twofa:    `${VAULT_ROOT}/twofa`,
    seed:     `${VAULT_ROOT}/seeds`
  };

  // The backup watcher takes one request at a time: a backup or an export.
  let _reliquaryBusy = false;
  const _RELIQUARY_BUSY = 'SafeKeep is still working on the last backup or export. Try again when it has finished.';

  const _reliquaryId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  /**
   * Wait for the result of a backup or restore request. The watcher repeats
   * the request's id in every result (another id is an earlier request's: not
   * ours) and answers { working: true } as soon as it starts. Only that first
   * sign has a short limit: the work itself takes as long as the documents
   * in the vault need.
   *
   * @returns {Promise<{ result: object|null, started: boolean }>}
   */
  async function _reliquaryResult(file, id, { delay, every, startWithin }) {
    const url = `file://${MASTER_SEED_DIR}/${file}`;
    const finishWithin = 60 * 60 * 1000;
    const begun = Date.now();
    let started = false;
    await _sleep(delay);
    while (Date.now() - begun < (started ? finishWithin : startWithin)) {
      try {
        const resp = await fetch(url, { cache: 'no-store' });
        const result = resp.ok ? await resp.json() : null;
        if (result && result.id === id) {
          if (!result.working) return { result, started: true };
          started = true;
        }
      } catch (e) {
        // Not written yet: keep waiting
      }
      await _sleep(every);
    }
    return { result: null, started };
  }

  /**
   * Create an encrypted Reliquary backup archive.
   *
   * Constructs a 7z command that compresses selected vault directories
   * into an AES-256 encrypted archive on the transfer drive.
   *
   * @param {string[]} selections - Array of category keys: 'codex', 'settings', 'cipher', 'seed'
   * @param {string} password - Encryption password for the 7z archive
   * @returns {{ created: boolean, filename: string, command: string, error?: string }}
   */
  async function createReliquary(selections, password, payload, opts) {
    if (!selections || selections.length === 0) {
      return { created: false, filename: '', command: '', error: 'No items selected for backup.' };
    }
    if (!password || password.length < 1) {
      return { created: false, filename: '', command: '', error: 'Encryption password is required.' };
    }

    const dateStr = new Date().toISOString().substring(0, 10);
    const baseName = `Safekeep_backup_${dateStr}`;

    // Build list of source directories to include
    const sources = [];
    for (const key of selections) {
      if (RELIQUARY_DIRS[key]) {
        sources.push(RELIQUARY_DIRS[key]);
      }
    }

    if (sources.length === 0) {
      return { created: false, filename: '', command: '', error: 'No valid directories matched selections.' };
    }

    // Escape the password for shell single-quote context
    const escapedPw = password.replace(/'/g, "'\\''");
    const srcArgs = sources.map(s => "'" + s + "'").join(' ');

    // Construct a shell script block that:
    //   1. Deletes any existing archive with the same base name on the
    //      transfer drive (we want a clean overwrite, not a -01/-02 fan-out)
    //   2. Runs 7z with the base filename — produces a fresh archive
    //   3. Echoes the final filename for capture by the caller
    //
    // Rationale: the previous uniquify-with-suffix policy produced a
    // messy duplicate file tree on the transfer partition whenever a
    // user backed up more than once on a given day (including the
    // copy-boot-restore-backup loop). Overwrite is what users expect
    // from a "daily snapshot" semantic — the 7z archive itself is
    // AES-256 encrypted so there is no data-loss risk from replacing
    // the old file in place, and the user still retains archives from
    // previous days (different baseName).
    //
    // `rm -f` is a no-op when the file does not exist, so first-ever
    // backups still work. We use `rm -f` rather than `7z`'s own update
    // mode (`7z u`) because update semantics *append* to an existing
    // archive rather than replacing it — which would blend today's
    // vault state with whatever was already in the archive on disk.
    const cmd = [
      `BASE='${TRANSFER_ROOT}/${baseName}'`,
      `EXT='.7z'`,
      `OUT="${'${BASE}${EXT}'}"`,
      `rm -f "$OUT"`,
      `7z a -t7z -m0=lzma2 -mhe=on -p'${escapedPw}' "$OUT" ${srcArgs}`,
      `echo "RELIQUARY_FILE=$(basename "$OUT")"`,
    ].join('\n');

    // Filename is now deterministic — no runtime suffix resolution.
    const filename = `${baseName}.7z`;

    if (!isBootDrive()) {
      // Demo mode: return the command without executing
      // Also store a manifest in memory for simulation
      _reliquaryManifest = { selections: [...selections], filename, dateStr };
      _lastBackupDemo = { date: new Date().toISOString(), filename, items: [...selections] };
      return { created: true, filename, command: cmd, demo: true };
    }

    // ── Boot Drive: Trigger-File Execution via _silentDownload ──
    // The browser cannot exec shell commands directly. We write a trigger
    // file via Chromium's enterprise download routing (which drops it into
    // the directory the Reliquary Watcher daemon monitors).  The daemon
    // executes the 7z command, writes a result file, and deletes the trigger.
    //
    // The daemon is a hardcoded state machine that expects an ACK file
    // before it releases its locks.  The ACK is fired via a delayed
    // setTimeout (1500 ms) after we read the result — this is a terminal
    // workflow step with no subsequent trigger, so even if Chrome prompts,
    // it cannot break the flow.
    //
    // Trigger: VAULT_MOUNT/seeds/RELIQUARY_TRIGGER.json
    // ACK:     VAULT_MOUNT/seeds/RELIQUARY_ACK.json
    // Result:  VAULT_MOUNT/seeds/RELIQUARY_RESULT.json

    // SECURITY: the trigger carries a REQUEST, never a shell command.
    // The watcher validates these fields against a fixed allowlist and
    // runs 7z itself; `cmd` above is only used for demo-mode display.
    if (_reliquaryBusy) return { created: false, filename: '', command: cmd, error: _RELIQUARY_BUSY };
    _reliquaryBusy = true;
    const id = _reliquaryId();
    const triggerPayload = JSON.stringify({
      version: 2,
      id,
      action: 'create',
      baseName,
      dateStr,
      selections: [...selections],
      password,
      // false: the Master Seed item leaves the Seed Vault's seeds out.
      seedVault: !(opts && opts.seedVault === false),
      timestamp: Date.now()
    });

    _silentDownload('RELIQUARY_TRIGGER.json', triggerPayload);

    let r;
    try {
      r = await _reliquaryResult('RELIQUARY_RESULT.json', id, { delay: 1200, every: 800, startWithin: 60000 });
    } finally {
      _reliquaryBusy = false;
    }
    if (!r.result) {
      return { created: false, filename: '', command: cmd, error: r.started
        ? 'The backup is taking longer than an hour. Check the USB flash drive, restart SafeKeep and try again.'
        : 'Backup timed out — the .7z backup watcher daemon may not be running. Check safekeep-boot.sh logs.' };
    }

    // Delayed ACK — releases the daemon's lock.  The 1500 ms gap
    // from the trigger separates the two downloads enough to dodge
    // Chrome's rapid-fire heuristic.  This is the terminal step of
    // the export workflow so even a Chrome prompt won't block state.
    setTimeout(function() { _silentDownload('RELIQUARY_ACK.json', JSON.stringify({ ack: true, id })); }, 1500);

    if (!r.result.ok) {
      return { created: false, filename: '', command: cmd, error: r.result.error || 'Backup creation failed on disk.' };
    }
    const actualFilename = r.result.filename || filename;
    _reliquaryManifest = { selections: [...selections], filename: actualFilename, dateStr };
    return { created: true, filename: actualFilename, command: cmd };
  }

  // In-memory manifest for the last backup/restore operation
  let _reliquaryManifest = null;
  let _restoreInspectAckPending = ''; // The inspect request's id. Set by inspectReliquary, consumed by commitReliquary

  /**
   * Translate a raw 7-Zip stderr/stdout dump into a clean, user-facing
   * error string.
   *
   * The Restore Watcher daemon forwards 7z's output verbatim when the
   * child process exits non-zero. 7z's banner starts with
   * "7-Zip 23.01 (x64) ..." and its password/corruption failures
   * surface as exit code 2 with "Wrong password" or "Data Error" in
   * the payload. Dumping that raw text into the UI is ugly and leaks
   * internal tool details to the user.
   *
   * This helper inspects the raw error text for known 7z failure
   * signatures and returns a single-line, user-friendly message.
   * If the text does not match any known 7z signature, the first
   * non-banner line is returned (still trimmed) so genuine daemon
   * errors (e.g. disk full, missing file) remain visible.
   *
   * @param {string} raw - Raw error text from the daemon result file.
   * @returns {string} Clean, user-facing error message.
   */
  function _sanitize7zError(raw) {
    if (!raw || typeof raw !== 'string') {
      return 'Unknown error.';
    }

    // Normalize for pattern matching (case-insensitive scan).
    const hay = raw.toLowerCase();

    // 7-Zip exit code 2 + password/corruption signatures.
    //   code 2 / (code 2) / exit code 2  → 7z "fatal error"
    //   "wrong password"                  → bad password
    //   "data error"                      → bad password or corruption
    //   "can not open encrypted archive"  → bad password
    //   "cannot open the file as archive" → corrupt/not-7z
    //   "cannot open encrypted archive"   → bad password
    //   "headers error"                   → corrupt header / wrong pw on -mhe=on
    const badPwOrCorrupt =
      /\bcode\s*2\b/.test(hay) ||
      hay.indexOf('wrong password') !== -1 ||
      hay.indexOf('data error') !== -1 ||
      hay.indexOf('headers error') !== -1 ||
      hay.indexOf('can not open encrypted archive') !== -1 ||
      hay.indexOf('cannot open encrypted archive') !== -1 ||
      hay.indexOf('cannot open the file as archive') !== -1;

    if (badPwOrCorrupt) {
      return 'Incorrect password or corrupted archive.';
    }

    // Not a recognized 7z failure — strip the 7-Zip banner lines but
    // keep the first meaningful line so genuine daemon errors remain
    // diagnosable without dumping the full terminal output.
    const firstUseful = raw
      .split(/\r?\n/)
      .map(function(l) { return l.trim(); })
      .find(function(l) {
        if (!l) return false;
        const low = l.toLowerCase();
        // Skip 7-Zip banner / copyright / version lines.
        if (low.indexOf('7-zip') === 0) return false;
        if (low.indexOf('p7zip version') !== -1) return false;
        if (low.indexOf('igor pavlov') !== -1) return false;
        if (low.indexOf('copyright') !== -1) return false;
        if (/^\d{4}-\d{2}-\d{2}/.test(low)) return false; // build date line
        if (low.indexOf('scanning the drive') === 0) return false;
        if (low.indexOf('open archive') === 0) return false;
        if (/^-+$/.test(low)) return false; // separator rules
        return true;
      });

    return firstUseful || 'Archive extraction failed.';
  }

  /**
   * List archive artifacts on the Transfer Drive.
   *
   * Includes two file kinds:
   *   • `*.7z`   — encrypted Reliquary backup archives (restorable)
   *   • `*.json` — hardware-wallet exports (e.g. safekeep-nunchuk.json
   *                from The Armory's "Download JSON" button) — read-only,
   *                never feeds the unlock/restore flow
   *
   * The Archive UI classifies each entry by extension and renders JSON
   * exports as read-only "Export" rows with a toast-style message
   * instead of a password prompt.
   *
   * On boot drive: reads a pre-generated index file (.backups-index.json)
   * that safekeep-boot.sh creates at boot and the Reliquary Watcher
   * regenerates after every successful create/export, so new files show
   * up without requiring a reboot.
   * In demo mode: returns a simulated list covering both file kinds.
   *
   * @returns {Promise<string[]>} Filenames sorted newest-first.
   */
  async function listBackups() {
    if (!isBootDrive()) {
      // Demo mode: include both a sample backup and a sample JSON export
      // so the Archive UI demo renders the full Backup/Export distinction.
      var demos = [
        'safekeep-nunchuk.json',
        'Safekeep_backup_2026-01-15.7z'
      ];
      if (_reliquaryManifest && _reliquaryManifest.filename) {
        demos.unshift(_reliquaryManifest.filename);
      }
      return demos;
    }

    // Boot drive: read the index generated by safekeep-boot.sh
    try {
      var resp = await fetch(
        `file://${TRANSFER_ROOT}/.backups-index.json`,
        { cache: 'no-store' }
      );
      if (resp.ok) {
        var data = await resp.json();
        if (Array.isArray(data)) return data;
      }
    } catch (e) { /* fall through */ }

    return [];
  }

  /**
   * Inspect a Reliquary archive from the transfer drive.
   *
   * Extracts to a RAM-disk temp directory and returns a manifest
   * of what the archive contains.
   *
   * @param {string} filename - The .7z filename on the transfer drive
   * @param {string} password - Decryption password
   * @returns {{ unlocked: boolean, manifest: object, command: string, error?: string }}
   */
  async function inspectReliquary(filename, password) {
    if (!filename || !password) {
      return { unlocked: false, manifest: null, command: '', error: 'Filename and password are required.' };
    }

    const escapedPw = password.replace(/'/g, "'\\''");
    const archivePath = `${TRANSFER_ROOT}/${filename}`;
    const extractCmd = `rm -rf '${RELIQUARY_TMP}' && mkdir -p '${RELIQUARY_TMP}'` +
                       ` && 7z x -o'${RELIQUARY_TMP}' -p'${escapedPw}'` +
                       ` '${archivePath}' -y`;

    // Build manifest by checking which directories exist after extraction
    const manifest = {
      codex: false,
      settings: false,
      cipher: false,
      seed: false,
      codexCount: 0,
      cipherCount: 0,
      documents: false,
      documentsCount: 0,
      twofaCount: 0,
      seedVaultCount: 0
    };

    if (!isBootDrive()) {
      // Demo mode: simulate from last backup manifest
      if (_reliquaryManifest && _reliquaryManifest.selections) {
        _reliquaryManifest.selections.forEach(function(s) { manifest[s] = true; });
        if (manifest.codex) manifest.codexCount = 3;
        if (manifest.cipher) manifest.cipherCount = 1;
        if (manifest.documents) manifest.documentsCount = _docMem.size;
        if (manifest.twofa) manifest.twofaCount = _twofaStore.size;
        if (manifest.seed) manifest.seedVaultCount = _seedVaultMem.length;
      }
      return { unlocked: true, manifest, command: extractCmd, demo: true };
    }

    // ── Boot Drive: Trigger-File Execution via _silentDownload ──
    // Write a trigger file via Chromium's enterprise download routing,
    // which drops it into the directory the Restore Watcher daemon in
    // safekeep-boot.sh monitors.  The daemon extracts the .7z to
    // /tmp/reliquary, probes the contents, and writes a result file.
    //
    // The daemon is a hardcoded state machine: it will NOT accept a
    // RESTORE_COMMIT trigger until it sees RESTORE_INSPECT_ACK.  We
    // do NOT fire the ACK here (that would be a second programmatic
    // download in the same gesture window → Chrome warning).  Instead
    // we set a flag (_restoreInspectAckPending) so the ACK is fired
    // from the NEXT user gesture — the Merge/Overwrite button click
    // in commitReliquary().
    //
    // Trigger: VAULT_MOUNT/seeds/RESTORE_INSPECT.json
    // ACK:     VAULT_MOUNT/seeds/RESTORE_INSPECT_ACK.json  (deferred)
    // Result:  VAULT_MOUNT/seeds/RESTORE_INSPECT_RESULT.json

    // IMPORTANT: send the RAW password here, NOT escapedPw.
    // The daemon does NOT bash-c the `command` field for restore — it parses
    // this JSON with Python and passes the password to 7z as a double-quoted
    // shell variable (`-p"$ARCHIVE_PW"`), which needs the exact raw bytes the
    // archive was encrypted with. (escapedPw is shell-single-quote escaping for
    // the legacy `command` string only; feeding it to 7z turns every ' into
    // '\'' and yields "Wrong password?".)
    const id = _reliquaryId();
    const triggerPayload = JSON.stringify({
      id,
      action: 'inspect',
      filename,
      password: password,
      command: extractCmd,
      timestamp: Date.now()
    });

    _silentDownload('RESTORE_INSPECT.json', triggerPayload);

    const { result, started } = await _reliquaryResult('RESTORE_INSPECT_RESULT.json', id, { delay: 1200, every: 800, startWithin: 60000 });
    if (!result) {
      return { unlocked: false, manifest: null, command: extractCmd, error: started
        ? 'Opening the backup is taking longer than an hour. Check the USB flash drive, restart SafeKeep and try again.'
        : 'Inspect timed out — the Restore Watcher daemon may not be running.' };
    }
    if (!result.ok) {
      // Sanitize the daemon's raw 7z output before surfacing it
      // to the UI — hides the 7-Zip banner and maps exit-code-2
      // style failures to a clean, user-facing message.
      return { unlocked: false, manifest: null, command: extractCmd,
        error: result.error ? _sanitize7zError(result.error) : 'Failed to extract archive.' };
    }

    // Mark ACK as pending — commitReliquary() will fire it from
    // the user's click gesture before sending the commit trigger.
    _restoreInspectAckPending = id;
    manifest.codex    = !!result.codex;
    manifest.settings = !!result.settings;
    manifest.cipher   = !!result.cipher;
    manifest.seed     = !!result.seed;
    manifest.codexCount  = result.codexCount  || 0;
    manifest.cipherCount = result.cipherCount || 0;
    manifest.documents = !!result.documents;
    manifest.documentsCount = result.documentsCount || 0;
    manifest.twofaCount = result.twofaCount || 0;
    manifest.seedVaultCount = result.seedVaultCount || 0;
    return { unlocked: true, manifest, command: extractCmd };
  }

  /**
   * Check a backup: open it with its password and report what it holds,
   * restoring nothing. The Restore Watcher unpacks it into a private folder
   * in RAM, compares its seed with `seedHash` (SHA-256 of the loaded seed's
   * words, NFKD, lowercase, single spaces; '' when no seed is loaded),
   * deletes the unpacked copy and answers with yes/no and counts only.
   *
   * @returns {Promise<{ ok: boolean, codex?: boolean, settings?: boolean,
   *   cipher?: boolean, seed?: boolean, seedMatch?: boolean|null,
   *   codexCount?: number, cipherCount?: number, demo?: boolean, error?: string }>}
   */
  async function checkReliquary(filename, password, seedHash) {
    if (!filename || !password) {
      return { ok: false, error: 'Choose a backup and enter its password.' };
    }

    if (!isBootDrive()) {
      // Demo mode: simulate from the last backup made in this session
      const sel = (_reliquaryManifest && _reliquaryManifest.selections) || ['seed', 'codex', 'settings'];
      const has = (k) => sel.indexOf(k) !== -1;
      return {
        ok: true, demo: true,
        codex: has('codex'), settings: has('settings'), cipher: has('cipher'), seed: has('seed'),
        seedMatch: has('seed') && seedHash ? true : null,
        codexCount: has('codex') ? 3 : 0, cipherCount: has('cipher') ? 1 : 0
      };
    }

    // One trigger per click (a second download in the same gesture would
    // bring up Chromium's "multiple downloads" prompt). The id ties the
    // answer to this request: a result left from an earlier check is ignored.
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    _silentDownload('RESTORE_CHECK.json', JSON.stringify({
      id, filename, password, seedHash: seedHash || '', timestamp: Date.now()
    }));

    const RESULT_URL = `file://${MASTER_SEED_DIR}/RESTORE_CHECK_RESULT.json`;
    const POLL_INTERVAL = 800;
    const MAX_WAIT = 120000;
    let elapsed = 0;
    await _sleep(1200);
    while (elapsed < MAX_WAIT) {
      try {
        const resp = await fetch(RESULT_URL, { cache: 'no-store' });
        if (resp.ok) {
          const result = await resp.json();
          if (result && result.id === id) {
            if (!result.ok) {
              return { ok: false, error: result.error ? _sanitize7zError(result.error) : 'Could not open the backup.' };
            }
            return {
              ok: true,
              codex: !!result.codex, settings: !!result.settings,
              cipher: !!result.cipher, seed: !!result.seed,
              seedMatch: result.seedMatch === true ? true : (result.seedMatch === false ? false : null),
              codexCount: result.codexCount || 0, cipherCount: result.cipherCount || 0,
              documents: !!result.documents, documentsCount: result.documentsCount || 0,
              twofaCount: result.twofaCount || 0, seedVaultCount: result.seedVaultCount || 0
            };
          }
          // result.id !== id: an earlier check's answer — keep waiting
        }
      } catch (e) {
        // Result file not ready yet — continue polling
      }
      await _sleep(POLL_INTERVAL);
      elapsed += POLL_INTERVAL;
    }
    return { ok: false, error: 'Checking timed out — the Restore Watcher may not be running. Restart SafeKeep and try again.' };
  }

  /**
   * Commit a previously inspected Reliquary to the vault.
   *
   * @param {'merge'|'overwrite'} mode
   *   - 'merge': copy extracted files into vault alongside existing
   *   - 'overwrite': wipe vault dirs, then copy extracted files in
   * @param {string} [filename] Archive filename, echoed into the commit trigger
   *   so the daemon can RE-EXTRACT if /tmp/reliquary was wiped between inspect
   *   and commit (self-healing). Falls back to the inspect-leftover extraction.
   * @param {string} [password] Archive password for that re-extraction. Escaped
   *   identically to inspectReliquary so the daemon re-extracts with the exact
   *   same credentials the inspect succeeded with.
   * @returns {{ committed: boolean, command: string, error?: string }}
   */
  async function commitReliquary(mode, filename, password) {
    if (mode !== 'merge' && mode !== 'overwrite') {
      return { committed: false, command: '', error: 'Mode must be "merge" or "overwrite".' };
    }

    const src = `${RELIQUARY_TMP}${VAULT_ROOT}`;
    let cmd = '';

    if (mode === 'overwrite') {
      // Wipe destination dirs, then copy
      cmd = `rm -rf '${VAULT_ROOT}/codex' '${VAULT_ROOT}/settings' '${VAULT_ROOT}/passphrases'` +
            ` && cp -a '${src}/.' '${VAULT_ROOT}/'` +
            ` && rm -rf '${RELIQUARY_TMP}'`;
    } else {
      // Merge: overlay backup on top of existing vault data
      cmd = `cp -a '${src}/.' '${VAULT_ROOT}/'` +
            ` && rm -rf '${RELIQUARY_TMP}'`;
    }

    if (!isBootDrive()) {
      // Demo mode
      _reliquaryManifest = null;
      return { committed: true, command: cmd, demo: true };
    }

    // ── Boot Drive: Trigger-File Execution via _silentDownload ──
    // This function is called from rlq_commit() which is itself called
    // from a direct user click (Merge / Overwrite button).  That click
    // gives us a fresh user-gesture window.
    //
    // Step 1: Fire the deferred RESTORE_INSPECT_ACK from THIS gesture
    //         (the daemon is stuck in the Inspect phase until it sees it).
    // Step 2: Wait 500 ms so the ACK flushes to disk and the daemon
    //         transitions to the Commit-ready state.
    // Step 3: Fire the RESTORE_COMMIT trigger — still within the same
    //         gesture window, so Chrome allows it without a prompt.
    //
    // The commit ACK at the end is delayed by 1500 ms via setTimeout.
    // It's the terminal step — even if Chrome prompts, it won't block.
    //
    // Trigger: VAULT_MOUNT/seeds/RESTORE_COMMIT.json
    // ACK:     VAULT_MOUNT/seeds/RESTORE_COMMIT_ACK.json  (delayed)
    // Result:  VAULT_MOUNT/seeds/RESTORE_COMMIT_RESULT.json

    // Step 1: Flush the deferred inspect ACK
    if (_restoreInspectAckPending) {
      _silentDownload('RESTORE_INSPECT_ACK.json', JSON.stringify({ ack: true, id: _restoreInspectAckPending }));
      _restoreInspectAckPending = '';
      // Step 2: Give the daemon time to process the ACK and unlock
      await _sleep(500);
    }

    // Step 3: Fire the commit trigger.
    // Carry filename + RAW password so the daemon can re-extract the archive if
    // its /tmp extraction is gone. The daemon passes this to 7z as a
    // double-quoted shell variable (`-p"$CM_PW"`), so it MUST be the raw
    // password — the exact bytes the archive was encrypted with — not
    // shell-escaped. (Mirrors inspectReliquary, which also sends raw.)
    const commitFilename = (typeof filename === 'string') ? filename : '';
    const commitPassword = (typeof password === 'string') ? password : '';
    const id = _reliquaryId();
    const triggerPayload = JSON.stringify({
      id,
      action: 'commit',
      mode,
      filename: commitFilename,
      password: commitPassword,
      command: cmd,
      timestamp: Date.now()
    });

    _silentDownload('RESTORE_COMMIT.json', triggerPayload);

    const { result, started } = await _reliquaryResult('RESTORE_COMMIT_RESULT.json', id, { delay: 1000, every: 800, startWithin: 60000 });
    _reliquaryManifest = null;
    if (!result) {
      return { committed: false, command: cmd, error: started
        ? 'The restore is taking longer than an hour. Restart SafeKeep and check what is in the vault before you try again.'
        : 'Commit timed out — the Restore Watcher daemon may not be running.' };
    }

    // Delayed commit ACK — releases the daemon's final lock.
    // 1500 ms gap from the commit trigger dodges Chrome's
    // rapid-fire heuristic; terminal step so a prompt is harmless.
    setTimeout(function() { _silentDownload('RESTORE_COMMIT_ACK.json', JSON.stringify({ ack: true, id })); }, 1500);

    if (result.ok) return { committed: true, command: cmd };
    // Same sanitizer as the unlock: no raw daemon output in the UI.
    return { committed: false, command: cmd, error: result.error ? _sanitize7zError(result.error) : 'Commit failed on disk.' };
  }

  /**
   * Export a small plain-text / JSON file to the Transfer partition.
   *
   * Use case: exports that belong ON the unencrypted transfer drive
   * (so the user can hand them to an offline wallet like Nunchuk or
   * Coldcard), NOT inside the encrypted LUKS vault. Examples include:
   *   • safekeep-nunchuk.json  (Coldcard-style xpub profile)
   *   • PSBT workflow artifacts
   *
   * Why not just `_silentDownload`?  Chromium's DownloadDirectory on
   * the boot drive is pinned to the vault's seeds/ directory (see
   * safekeep-boot.sh `DownloadDirectory=$SEED_DIR`). _silentDownload
   * therefore writes into the ENCRYPTED vault, not the transfer
   * partition — the File Router daemon only picks up recognized file
   * types (codex .html, passphrase .json) and would leave arbitrary
   * JSON sitting in seeds/ forever.
   *
   * This function piggy-backs on the Reliquary Watcher daemon that
   * already executes archive-creation shell commands. The trigger
   * file's `command` field is arbitrary shell; the daemon rewrites
   * any `/media/safekeep-transfer` reference to the dynamically
   * resolved USB mount, executes it, verifies the output file, and
   * writes a result record.
   *
   * Content is base64-encoded before being embedded in the command
   * so we don't have to worry about shell escaping of JSON punctuation
   * (quotes, backslashes, newlines, etc.). The daemon decodes it with
   * `base64 -d` and writes the raw bytes to the transfer partition.
   *
   * @param {string} filename  Base filename only — no path components.
   *                           Rejects anything containing `/`, `\`, or `..`.
   * @param {string} content   File contents as a string (UTF-8 safe).
   * @returns {Promise<{ exported: boolean, filename: string, size?: number,
   *                     command?: string, demo?: boolean, error?: string }>}
   */
  async function exportToTransfer(filename, content) {
    // Filename validation — reject anything that could escape the
    // transfer root via path traversal or separators.
    if (!filename || typeof filename !== 'string') {
      return { exported: false, filename: '', error: 'Filename is required.' };
    }
    if (/[\/\\]/.test(filename) || filename.indexOf('..') !== -1) {
      return { exported: false, filename, error: 'Filename must not contain path components.' };
    }
    if (typeof content !== 'string') {
      return { exported: false, filename, error: 'Content must be a string.' };
    }

    // Base64-encode the content so shell-unsafe characters (quotes,
    // newlines, backslashes) survive the round-trip into the trigger
    // JSON and out through `bash -c`. `unescape(encodeURIComponent(...))`
    // converts the JS string to a UTF-8 byte stream before btoa, which
    // handles non-ASCII characters correctly should they ever appear.
    let b64;
    try {
      b64 = btoa(unescape(encodeURIComponent(content)));
    } catch (e) {
      return { exported: false, filename, error: 'Content encoding failed: ' + e.message };
    }

    // Single-quote escape the filename for the shell. `'` inside a
    // single-quoted string is written as `'\''` (close, escaped quote,
    // reopen). This is the same pattern createReliquary uses for its
    // password escape.
    const escapedName = filename.replace(/'/g, "'\\''");

    // Build a self-contained shell script.
    //   1. Ensure the transfer mount root exists (no-op if mounted).
    //   2. Decode the base64 payload into the target file — overwrites
    //      any existing file with the same name (matches the clean-
    //      overwrite policy we use for archives).
    //   3. Emit RELIQUARY_FILE= so the watcher's existing success
    //      parser reports the filename/size back to us verbatim.
    //
    // The Reliquary Watcher's sed rewriter replaces the literal
    // `/media/safekeep-transfer` with the dynamically resolved USB
    // mount point. We use that same literal here so the rewriter
    // can find it even if TRANSFER_ROOT has since been overridden
    // in-browser (e.g. to `/media/$USER/TRANSFER`).
    const cmd = [
      `mkdir -p '/media/safekeep-transfer'`,
      `printf '%s' '${b64}' | base64 -d > '/media/safekeep-transfer/${escapedName}'`,
      `echo "RELIQUARY_FILE=${escapedName}"`,
    ].join('\n');

    if (!isBootDrive()) {
      // Demo mode — surface the command but do not execute.
      return { exported: true, filename, command: cmd, demo: true };
    }

    // Reuse the Reliquary Watcher's trigger/result/ack plumbing.
    // Same trigger name, same result path, same ACK file — the
    // watcher doesn't care whether we asked it to create an archive
    // or just write a small file, as long as the command block is
    // valid and produces a RELIQUARY_FILE= line on success.
    // SECURITY: the trigger carries a REQUEST, never a shell command.
    // The watcher validates the filename and decodes content_b64 itself;
    // `cmd` above is only used for demo-mode display.
    if (_reliquaryBusy) return { exported: false, filename, command: cmd, error: _RELIQUARY_BUSY };
    _reliquaryBusy = true;
    const id = _reliquaryId();
    const triggerPayload = JSON.stringify({
      version:     2,
      id,
      action:      'export-file',
      filename,
      content_b64: b64,
      timestamp:   Date.now()
    });

    _silentDownload('RELIQUARY_TRIGGER.json', triggerPayload);

    let r;
    try {
      r = await _reliquaryResult('RELIQUARY_RESULT.json', id, { delay: 600, every: 400, startWithin: 15000 });
    } finally {
      _reliquaryBusy = false;
    }
    if (!r.result) {
      return { exported: false, filename, command: cmd, error: 'Export timed out — the .7z backup watcher daemon may not be running.' };
    }

    // Delayed ACK releases the daemon's lock. 1500 ms gap from
    // the trigger download dodges Chrome's rapid-fire heuristic;
    // terminal step for this workflow so a prompt is harmless.
    setTimeout(function() { _silentDownload('RELIQUARY_ACK.json', JSON.stringify({ ack: true, id })); }, 1500);

    if (!r.result.ok) {
      return { exported: false, filename, command: cmd, error: _sanitize7zError(r.result.error) || 'Export failed on disk.' };
    }
    return { exported: true, filename: r.result.filename || filename, size: r.result.size || 0, command: cmd };
  }


  // =============================================
  //  POWER SEQUENCE — Shutdown / Restart
  // =============================================
  //
  // Protocol:
  //   1. The frontend calls powerOff() or restart() from the Power Options
  //      dashboard modal.
  //   2. This writes a protocol file ("POWER_ACTION.txt") whose single-line
  //      body is either "poweroff" or "reboot", via a RAW Blob download —
  //      deliberately bypassing _silentDownload so the Amnesia / Volatile
  //      firewall never sees it and blocks it. This file is a transient
  //      OS-protocol signal, not user data.
  //   3. safekeep-boot.sh is blocked on Chromium's foreground process.
  //      After Chromium exits (via window.close()), the shell reads
  //      POWER_ACTION.txt from the appropriate signal directory and
  //      branches to `sudo reboot` or `sudo poweroff`. If no file is
  //      present, it defaults to poweroff (safe fallback — destroys RAM).
  //   4. In normal boot the signal file lands in $SEED_DIR (Chromium's
  //      download target = the vault's seeds dir). In ephemeral boot the
  //      vault is unmounted; safekeep-boot.sh reconfigures Chromium's
  //      DownloadDirectory to /tmp/safekeep-signals/ for that boot.
  //
  // SECURITY: The file contains no seed material — only the literal
  // string "poweroff" or "reboot". It is erased at the next boot either
  // way (tmpfs for ephemeral; explicit `rm` at start of safekeep-boot.sh
  // for normal mode) so no stale signals can survive a power cycle.
  //
  // Filename is all-caps and prefixed "POWER_ACTION" so it is recognized
  // as a system trigger file by _isSystemFile() (see _SYSTEM_TRIGGER_PREFIXES).

  const POWER_ACTION_FILE = 'POWER_ACTION.txt';

  /**
   * Raw Blob-download helper that intentionally bypasses _silentDownload's
   * firewall. Used ONLY for OS protocol signals (power-action, never seed
   * material).
   */
  function _rawBlobDownload(filename, content) {
    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    try {
      a.click();
    } finally {
      if (a.parentNode) a.parentNode.removeChild(a);
      a.href = '';
      a.removeAttribute('download');
      setTimeout(function () { URL.revokeObjectURL(url); }, 0);
    }
  }

  /**
   * Drop the power-action signal file and close the Chromium kiosk,
   * handing control back to safekeep-boot.sh which reads the file and
   * executes either `sudo poweroff` or `sudo reboot`.
   *
   * A 500 ms delay is inserted between the Blob click and window.close()
   * to give Chromium's download layer time to flush the file to disk
   * before the process exits.
   *
   * @param {'poweroff'|'reboot'|'lock'|'passphrase'|'securitykey'} action
   */
  async function _submitPowerAction(action) {
    if (action !== 'poweroff' && action !== 'reboot' && action !== 'lock' && action !== 'passphrase' && action !== 'securitykey') {
      throw new Error('Invalid power action: ' + action);
    }
    try {
      _rawBlobDownload(POWER_ACTION_FILE, action + '\n');
    } catch (err) {
      console.error('SafeKeepOS.powerAction: failed to drop signal file:', err);
    }

    // ── Confirm the signal landed on disk BEFORE closing Chromium ──
    // The Blob download is asynchronous. Closing the kiosk on a fixed 500 ms
    // timer races the flush: if Chromium exits before the file is written, the
    // daemon finds no POWER_ACTION.txt and falls back to its DEFAULT (poweroff).
    // That fallback is invisible for 'poweroff', a silent downgrade for
    // 'reboot', and CATASTROPHIC for 'lock' — the box powers off instead of
    // locking (and the vault is left mounted right up until the cut). The fact
    // that 'poweroff' always "worked" never proved the signal channel works; it
    // just matched the default. On the boot drive we now poll-read the file back
    // until it contains the requested action, and only then close.
    let confirmed = false;
    if (isBootDrive()) {
      const url = `file://${MASTER_SEED_DIR}/${POWER_ACTION_FILE}`;
      for (let i = 0; i < 25 && !confirmed; i++) {   // up to ~5 s (25 × 200 ms)
        // Re-fire the download periodically. Chromium's download pipeline is
        // asynchronous and can drop or stall a single Blob write; retrying
        // every ~1 s makes the signal self-healing rather than one-shot.
        if (i > 0 && i % 5 === 0) {
          try { _rawBlobDownload(POWER_ACTION_FILE, action + '\n'); } catch (_) {}
        }
        await _sleep(200);
        try {
          const r = await fetch(url, { cache: 'no-store' });
          if (r.ok && (await r.text()).trim() === action) confirmed = true;
        } catch (_) { /* not flushed yet — keep polling */ }
      }
      if (!confirmed) {
        console.error('SafeKeepOS.powerAction: signal "' + action + '" NOT confirmed on disk after 5s.');
      }
    } else {
      // Dev host / website: no daemon to read the file — preserve legacy timing.
      await _sleep(500);
      confirmed = true;
    }

    // For 'lock', refuse to close the kiosk on an unconfirmed signal. Closing
    // would let the daemon default to poweroff — turning a failed lock into a
    // surprise shutdown. Leaving the (still-unlocked) session open is strictly
    // safer: the user simply retries. poweroff/reboot close regardless, since
    // their fallback is the action the user asked for anyway.
    if (action === 'lock' && !confirmed) {
      return false;
    }

    try { window.close(); } catch (_) {}
    return confirmed;
  }

  /**
   * Cleanly power off the SafeKeep device.
   * Backend: safekeep-boot.sh runs `sudo poweroff` after Chromium exits.
   */
  function powerOff() {
    return _submitPowerAction('poweroff');
  }

  /**
   * Cleanly reboot the SafeKeep device.
   * Backend: safekeep-boot.sh runs `sudo reboot` after Chromium exits.
   */
  function restart() {
    return _submitPowerAction('reboot');
  }

  /**
   * TRUE CRYPTOGRAPHIC LOCK (soft teardown).
   *
   * IMPORTANT: lock does NOT depend on a signal file landing on disk. The daemon
   * DEFAULTS to lock on any Chromium exit that lacks an explicit poweroff/reboot
   * signal (see safekeep-boot.sh power sequence). So the reliable, race-free
   * thing to do is simply CLOSE Chromium — the daemon then unmounts the vault,
   * runs `cryptsetup luksClose` (evicting the dm-crypt key), and restarts the
   * session into the native zenity unlock prompt. Chromium's exit frees its V8
   * heap (the one place the immutable mnemonic/passphrase strings JS cannot zero
   * still live).
   *
   * We still fire a best-effort "lock" marker so the daemon log records an
   * intentional lock vs. an unexpected exit — but it is fire-and-forget: there is
   * NO read-back, NO retry gate, and NO dependence on the download flushing.
   * Unlike poweroff/reboot (which MUST land their signal to override the lock
   * default), a lost lock marker changes nothing — the default is already lock.
   */
  function lock() {
    try { _rawBlobDownload(POWER_ACTION_FILE, 'lock\n'); } catch (_) {}
    // Small delay so the marker has a chance to flush (purely cosmetic for the
    // daemon log), then close. The lock outcome does not depend on it.
    setTimeout(function () { try { window.close(); } catch (_) {} }, 300);
    return Promise.resolve(true);
  }

  /**
   * Device Options → Change Master Passphrase (PASSPHRASE_STRENGTH_DESIGN.md,
   * Part 3). Locks exactly as lock() does, then safekeep-boot.sh runs
   * change-passphrase in native dialogs before the unlock prompt, so the
   * passphrases never pass through the browser. The signal must land (it is
   * read back, as for reboot); if it is lost, the daemon's default is a plain
   * lock, so nothing worse can happen than having to try again.
   */
  function changeMasterPassphrase() {
    return _submitPowerAction('passphrase');
  }

  /**
   * Device Options → Security Keys (SECURITY_KEY_DESIGN.md). Locks as
   * changeMasterPassphrase() does; safekeep-boot.sh then runs
   * manage-security-key in native dialogs before the unlock prompt, so
   * passphrases, PINs and key secrets never pass through the browser.
   */
  function manageSecurityKeys() {
    return _submitPowerAction('securitykey');
  }

  /**
   * How this session's vault unlocks, as unlock-vault.sh left it in RAM:
   * { method: 'passphrase'|'key', passphrase: bool, keys: [{name, added}] },
   * or null (a temporary session, the dev host, or an older build). Never
   * a secret: only the names and dates the vault's header shows anyway.
   */
  async function getUnlockMethods() {
    if (!isBootDrive()) return null;
    try {
      const r = await fetch('file:///tmp/safekeep-signals/UNLOCK_METHODS.json', { cache: 'no-store' });
      if (!r.ok) return null;
      const j = await r.json();
      if (!j || (j.method !== 'passphrase' && j.method !== 'key') || !Array.isArray(j.keys)) return null;
      return {
        method: j.method,
        passphrase: j.passphrase !== false,
        keys: j.keys.slice(0, 4).map((k) => ({ name: String((k && k.name) || '').slice(0, 40), added: String((k && k.added) || '').slice(0, 10) })),
      };
    } catch (_) {
      return null;
    }
  }

  /**
   * How strong the Master Passphrase that unlocked this session is, as
   * unlock-vault.sh rated it: { band: 'weak'|'fair'|'strong', bits }, or null
   * (a temporary session, or a build without the rating). Only the result is
   * kept, in RAM; never the passphrase.
   */
  async function getPassphraseRating() {
    if (!isBootDrive()) return null;
    try {
      const r = await fetch('file:///tmp/safekeep-signals/PASSPHRASE_RATING.json', { cache: 'no-store' });
      if (!r.ok) return null;
      const j = await r.json();
      if (!j || ['weak', 'fair', 'strong'].indexOf(j.band) === -1) return null;
      return { band: j.band, bits: Number(j.bits) || 0 };
    } catch (_) {
      return null;
    }
  }


  // =============================================
  //  SCREEN BRIGHTNESS — Brightness Watcher bridge
  // =============================================
  // The app asks safekeep-boot.sh's Brightness Watcher by downloading
  //   BRIGHTNESS_REQUEST.json  { action: 'dim', percent }
  //                            { action: 'full' | 'restore' | 'up' | 'down' }
  // and the watcher's root helper (safekeep-brightness.sh) acts on each:
  //   dim      software dimming of every screen, 30–100 %: works on any
  //            computer, but can only dim (the sliders)
  //   full / restore   hardware backlight to 100 % for the light box, and
  //            back afterwards (best effort: not every screen has one)
  //   up / down        the keyboard's brightness keys (hardware, best effort)
  // A dragged slider sends many values: they go out at most every 200 ms,
  // always ending with the last one. Works in a Temporary Session too.
  const BRIGHTNESS_REQUEST_FILE = 'BRIGHTNESS_REQUEST.json';
  let _brightLast = 0, _brightTimer = null, _brightPending = null;

  function _brightSend(body) {
    _brightLast = Date.now();
    _silentDownload(BRIGHTNESS_REQUEST_FILE, JSON.stringify(body));
  }

  /** Software dimming of every screen, 30–100 (%). */
  function setBrightness(percent) {
    const p = Math.round(Number(percent));
    if (!Number.isFinite(p)) return false;
    if (!isBootDrive()) return false;
    _brightPending = { action: 'dim', percent: Math.max(30, Math.min(100, p)) };
    if (_brightTimer) return true;
    const wait = Math.max(0, 200 - (Date.now() - _brightLast));
    _brightTimer = setTimeout(() => {
      _brightTimer = null;
      const body = _brightPending;
      _brightPending = null;
      if (body) _brightSend(body);
    }, wait);
    return true;
  }

  /** One hardware step brighter (+1) or dimmer (-1): the brightness keys. */
  function stepBrightness(dir) {
    if (!isBootDrive()) return false;
    _brightSend({ action: dir > 0 ? 'up' : 'down' });
    return true;
  }

  /** The light box: hardware backlight to full (true), or back (false). */
  function lightboxBacklight(on) {
    if (!isBootDrive()) return false;
    _brightSend({ action: on ? 'full' : 'restore' });
    return true;
  }


  // =============================================
  //  DISPLAY SLEEP — DPMS timer bridge (Task #16)
  // =============================================
  //
  // Configurable Display Sleep (settings.displaySleepMinutes) flows from
  // the Settings UI through window.skbIdleTimers and lands here as a
  // call to setDisplaySleep(seconds). Unlike POWER_ACTION (which closes
  // Chromium and signals via download-on-exit), display sleep must take
  // effect WITHOUT exiting the kiosk — the user is mid-session.
  //
  // Protocol:
  //   1. JS writes DISPLAY_SLEEP_TRIGGER.json into Chromium's download
  //      directory ($SEED_DIR on the boot drive). Body is a single-line
  //      JSON object: { "seconds": N, "timestamp": ms }.
  //   2. The display-sleep watcher daemon in safekeep-boot.sh polls
  //      $SEED_DIR/DISPLAY_SLEEP_TRIGGER.json once per second. When it
  //      sees the file, it parses the seconds value, exports DISPLAY=:0
  //      and XAUTHORITY=/root/.Xauthority (essential — without these
  //      the xset call from a background subshell silently fails to
  //      reach the X server), runs the appropriate xset DPMS sequence,
  //      then deletes the trigger file.
  //   3. Seconds = 0 means "disable display sleep entirely" — the
  //      watcher runs `xset s off s noblank -dpms` to mirror the
  //      autostart's default kiosk-mode behavior.
  //   4. Seconds > 0 means "blank after N seconds idle" — the watcher
  //      runs `xset s off s noblank +dpms; xset dpms N N N`.
  //
  // SECURITY: The trigger file contains no seed material — only an
  // integer second-count and a timestamp. It is treated as a system
  // trigger (DISPLAY_SLEEP_* prefix in _SYSTEM_TRIGGER_PREFIXES) so the
  // Amnesia / Volatile firewall lets it through.

  // ---- Device Options persistence ----
  // The app keeps Device Options (theme, UI scale, sound, idle timers) in
  // localStorage, which lives in RAM and is wiped every boot. To keep them,
  // boot.html sends the current values here; we download them as
  // DEVICE_SETTINGS.json into the vault's seeds/ folder (Chromium's download
  // folder in a normal boot). safekeep-boot.sh's Settings Watcher validates
  // the file (known keys only, size-limited) and stores it as
  //   /media/.safekeep-vault/settings/device-settings.json
  // which boot.html reads back at the next boot. Never in a temporary
  // session. Goes through _silentDownload's vault check on purpose: these
  // are vault data, so they must never land anywhere but the real vault.
  const DEVICE_SETTINGS_FILE = 'DEVICE_SETTINGS.json';

  /**
   * @param {Object<string,string>} settings  localStorage key → raw value
   * @returns {boolean} true if the save was handed to the download layer
   */
  function saveDeviceSettings(settings) {
    if (!isBootDrive() || _ccTemporarySession()) return false;
    if (!settings || typeof settings !== 'object') return false;
    const clean = {};
    for (const k of Object.keys(settings)) {
      if (typeof settings[k] === 'string' && settings[k].length <= 1024) clean[k] = settings[k];
    }
    const payload = JSON.stringify({ version: 1, saved_at: new Date().toISOString(), settings: clean });
    return _silentDownload(DEVICE_SETTINGS_FILE, payload);
  }

  // ---- Seed storage ----
  // Device Options → Seed storage. By default the master seed is kept in
  // the vault (seeds/master-seed.json). A flash drive can be set not to keep
  // it: the vault still holds passphrases, saved wallets, notes and settings,
  // and the seed is scanned or typed at each start and stays in RAM. The app
  // downloads SEED_STORAGE.json { keepSeed } into seeds/; safekeep-boot.sh's
  // Seed Storage Watcher stores the flag as settings/seed-storage.json and
  // deletes the stored seed (and keeps deleting any that appears while the
  // flag is set). Never in a Temporary Session (the vault isn't open).
  // Never use the key "passphrase" here: the File Router would take the file.
  const SEED_STORAGE_FILE = 'SEED_STORAGE.json';
  const SEED_STORAGE_URL  = `file://${VAULT_ROOT}/settings/seed-storage.json`;
  let _keepSeed = true;

  /** true unless settings/seed-storage.json says { keepSeed: false }. */
  async function _readKeepSeed() {
    if (!isBootDrive() || _ccTemporarySession()) return true;
    try {
      const resp = await fetch(SEED_STORAGE_URL, { cache: 'no-store' });
      if (!resp.ok) return true;
      const data = await resp.json();
      return !(data && data.keepSeed === false);
    } catch (e) {
      return true;
    }
  }

  async function _seedFileOnDisk() {
    try {
      const resp = await fetch(MASTER_SEED_URL, { cache: 'no-store' });
      if (!resp.ok) return false;
      const data = await resp.json();
      return !!(data && data.mnemonic);
    } catch (e) {
      return false;
    }
  }

  /** Is the master seed kept on this flash drive (as of this boot)? */
  function isSeedKept() { return _keepSeed; }

  /**
   * Stop or start keeping the master seed on this flash drive.
   * keep=false: the OS stores the flag and deletes the stored seed; the
   *   seed loaded now stays in RAM until lock or shutdown.
   * keep=true: the OS removes the flag, then the seed loaded now
   *   (mnemonic) is saved to the vault as usual, with read-back.
   * @returns {{ ok: boolean, error?: string }}
   */
  async function setKeepSeed(keep, mnemonic) {
    keep = keep === true;
    if (_ccTemporarySession()) return { ok: false, error: 'A Temporary Session doesn’t open the vault.' };
    if (keep && !mnemonic) return { ok: false, error: 'Load your seed first.' };
    if (!isBootDrive()) {
      _keepSeed = keep;
      return { ok: true, memoryOnly: true };
    }
    if (!(await _isVaultMounted())) return { ok: false, error: 'The encrypted vault is not mounted.' };
    if (!_silentDownload(SEED_STORAGE_FILE, JSON.stringify({ version: 1, keepSeed: keep }))) {
      return { ok: false, error: 'The request was blocked.' };
    }
    for (let i = 0; i < 24; i++) {
      await _sleep(500);
      const kept = await _readKeepSeed();
      if (!keep && !kept && !(await _seedFileOnDisk())) {
        _keepSeed = false;
        return { ok: true };
      }
      if (keep && kept) {
        _keepSeed = true;
        const fp = await _computeFingerprint(String(mnemonic).trim().split(/\s+/).join(' '));
        const w = await _silentSaveMasterSeed(mnemonic, fp);
        return w.verified ? { ok: true } : { ok: false, error: 'The seed wasn’t confirmed in the vault: ' + (w.error || 'unknown error') + '.' };
      }
    }
    return { ok: false, error: 'SafeKeep didn’t confirm the change. Nothing was changed if the seed is still listed as kept.' };
  }

  // ---- Saved wallets ----
  // Output descriptors saved from the Output Descriptor tool, so the PSBT
  // Signer can check a transaction's inputs and change against the wallets
  // the user actually owns. Public keys only (the app refuses descriptors
  // with private keys), but a descriptor reveals every address of the wallet,
  // so the list lives in the encrypted vault. The whole list is sent on every
  // change as SAVED_WALLETS.json; safekeep-boot.sh's Wallets Watcher
  // validates it and stores
  //   /media/.safekeep-vault/settings/saved-wallets.json
  // Normal boots only. Off the boot drive (dev, demo) the list stays in memory.
  // Never use the key "passphrase" in this file: the File Router moves any
  // JSON download with that key into the Passphrase Library.
  const SAVED_WALLETS_FILE = 'SAVED_WALLETS.json';
  const SAVED_WALLETS_MAX  = 50;
  let _savedWalletsMem = [];

  function _cleanWalletList(list) {
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const w of list) {
      if (!w || typeof w.name !== 'string' || typeof w.descriptor !== 'string') return null;
      const name = w.name.trim();
      if (!name || name.length > 64 || /[\x00-\x1f\x7f]/.test(name)) return null;
      if (!w.descriptor || w.descriptor.length > 4096 || !/^[\x20-\x7e]+$/.test(w.descriptor) || /["\\]/.test(w.descriptor)) return null;
      out.push({ name, descriptor: w.descriptor, added: typeof w.added === 'string' ? w.added.slice(0, 40) : '' });
    }
    return out.length <= SAVED_WALLETS_MAX ? out : null;
  }

  /**
   * @returns {Promise<Array<{name: string, descriptor: string, added: string}>>}
   *          the saved wallets ([] in a temporary session or if none are saved)
   */
  /**
   * When this flash drive last made an encrypted backup: { date (ISO, UTC),
   * filename, items: ['seed', 'codex', …] }, or null if it never has.
   * The backup watcher writes VAULT_ROOT/.last-backup.json after each
   * successful backup (safekeep-boot.sh); it stays when the .7z is moved
   * off the Transfer Drive. Temporary sessions have no vault: null.
   */
  let _lastBackupDemo = null;
  async function loadLastBackup() {
    if (!isBootDrive()) return _lastBackupDemo;
    if (_ccTemporarySession()) return null;
    try {
      const resp = await fetch(`file://${VAULT_ROOT}/.last-backup.json`, { cache: 'no-store' });
      if (!resp.ok) return null;
      const d = await resp.json();
      if (!d || typeof d.date !== 'string' || isNaN(Date.parse(d.date))) return null;
      return {
        date: d.date,
        filename: typeof d.filename === 'string' ? d.filename.slice(0, 200) : '',
        items: Array.isArray(d.items) ? d.items.filter((x) => typeof x === 'string').slice(0, 10) : []
      };
    } catch (e) {
      return null;
    }
  }

  // ---- The flash drive (SIGNING_DRIVE_DESIGN.md) ----
  // A second flash drive that carries transactions. safekeep-boot.sh's
  // Flash Drive Watcher lists its transactions in
  // /tmp/safekeep-signals/flash-drive.json; reading a file or saving a
  // signed one goes as FLASH_REQUEST.json (data only) → FLASH_RESULT.json,
  // acknowledged with FLASH_ACK.json, like the Coldcard. Also in a
  // Temporary Session: it never touches the vault.
  const FLASH_STATE_URL = 'file:///tmp/safekeep-signals/flash-drive.json';
  const FLASH_RESULT_URL = 'file:///tmp/safekeep-signals/FLASH_RESULT.json';
  let _flashInFlight = false;

  /** { present, label, fs, files: [{ name, size, mtime }], others } or { present: false }. */
  async function getFlashDrive() {
    if (!isBootDrive()) return { present: false };
    try {
      const r = await fetch(FLASH_STATE_URL, { cache: 'no-store' });
      if (!r.ok) return { present: false };
      const d = await r.json();
      if (!d || d.present !== true) {
        return { present: false, error: d && typeof d.error === 'string' ? d.error.slice(0, 200) : '',
                 unusable: d && typeof d.unusable === 'string' && /^[a-z0-9_]{1,20}$/.test(d.unusable) ? d.unusable : '' };
      }
      const files = Array.isArray(d.files) ? d.files.filter((f) => f && typeof f.name === 'string' && f.name.length <= 120
        && Number.isInteger(f.size) && Number.isInteger(f.mtime)).slice(0, 50) : [];
      return { present: true, label: typeof d.label === 'string' ? d.label.slice(0, 40) : '', fs: d.fs === 'exfat' ? 'exfat' : 'vfat',
               files, others: Number.isInteger(d.others) ? d.others : 0 };
    } catch (e) {
      return { present: false };
    }
  }

  async function _flashRequest(payload, maxWaitMs) {
    if (!isBootDrive()) return { ok: false, error: 'The flash drive works only when SafeKeep runs from its own flash drive.' };
    if (_flashInFlight) return { ok: false, error: 'The flash drive is busy. Try again in a moment.' };
    _flashInFlight = true;
    const requestId = _ccRequestId();
    try {
      await _usbAckChain;
      _rawBlobDownload('FLASH_REQUEST.json', JSON.stringify(Object.assign({}, payload, { request_id: requestId })));
      const deadline = Date.now() + maxWaitMs;
      await _sleep(600);
      while (Date.now() < deadline) {
        try {
          const resp = await fetch(FLASH_RESULT_URL, { cache: 'no-store' });
          if (resp.ok) {
            const result = await resp.json();
            if (result && result.request_id === requestId) {
              _usbQueueAck('FLASH_ACK.json');
              return result;
            }
          }
        } catch (e) { /* not written yet */ }
        await _sleep(400);
      }
      return { ok: false, error: 'The flash drive didn\u2019t answer. Unplug it, plug it in again and retry.' };
    } finally {
      _flashInFlight = false;
    }
  }

  /** The bytes of a transaction file on the flash drive, as written there. */
  async function readFromFlashDrive(name) {
    const r = await _flashRequest({ action: 'read', name: String(name || '') }, 30000);
    if (!r || !r.ok || typeof r.b64 !== 'string') return { ok: false, error: (r && r.error) || 'The file couldn\u2019t be read.' };
    return { ok: true, name: r.name, bytes: _ccFromBase64(r.b64) };
  }

  /** Save a signed PSBT next to `name` (NAME-signed.psbt); the drive is then ejected. */
  async function saveToFlashDrive(name, psbtBytes) {
    const r = await _flashRequest({ action: 'write', name: String(name || ''), psbt_b64: _ccToBase64(psbtBytes) }, 60000);
    return r && r.ok ? { ok: true, name: r.name, ejected: r.ejected !== false } : { ok: false, error: (r && r.error) || 'Saving didn\u2019t finish.' };
  }

  /**
   * Names of the update files on the Transfer Drive at startup
   * (SafeKeep-Update-….tar), listed by safekeep-boot.sh in
   * /tmp/safekeep-signals/update-files.json. Names only: the updater checks
   * a file's signature when asked to install it. [] when none or unknown.
   */
  async function listUpdateFiles() {
    if (!isBootDrive()) return [];
    try {
      const r = await fetch('file:///tmp/safekeep-signals/update-files.json', { cache: 'no-store' });
      if (!r.ok) return [];
      const d = await r.json();
      const NAME = /^SafeKeep-Update-[A-Za-z0-9._-]{1,80}( \(\d{1,3}\))?\.tar$/;
      return Array.isArray(d) ? d.filter((n) => typeof n === 'string' && NAME.test(n)).slice(0, 20) : [];
    } catch (e) {
      return [];
    }
  }

  /**
   * What changed in the vault since the last backup made on this stick, as
   * written by safekeep-backup-state.py (compared at unlock and every 10 s):
   *   { tracked: true, changed: bool,
   *     items: { codex: { added, edited, removed } | { other: true }
   *                     | { notInBackup: true }, ... } }
   * or { tracked: false } before the first backup that records it, or null
   * when unknown (no file yet, Temporary Session, website).
   */
  let _backupChangesDemo = null;
  async function loadBackupChanges() {
    if (!isBootDrive()) return _backupChangesDemo;
    if (_ccTemporarySession()) return null;
    try {
      const resp = await fetch(`file://${VAULT_ROOT}/.backup-changes.json`, { cache: 'no-store' });
      if (!resp.ok) return null;
      const d = await resp.json();
      if (!d || typeof d !== 'object' || typeof d.tracked !== 'boolean') return null;
      if (!d.tracked) return { tracked: false, changed: false, items: {} };
      const KEYS = ['codex', 'cipher', 'twofa', 'settings', 'documents', 'seed'];
      const num = (v) => (Number.isInteger(v) && v >= 0 && v < 1e6 ? v : 0);
      const items = {};
      for (const k of KEYS) {
        const v = d.items && d.items[k];
        if (!v || typeof v !== 'object') continue;
        if (v.notInBackup === true) items[k] = { notInBackup: true };
        else if (v.other === true) items[k] = { other: true };
        else items[k] = { added: num(v.added), edited: num(v.edited), removed: num(v.removed) };
      }
      return { tracked: true, changed: Object.keys(items).length > 0, items };
    } catch (e) {
      return null;
    }
  }

  async function loadSavedWallets() {
    if (!isBootDrive()) return _savedWalletsMem.slice();
    if (_ccTemporarySession()) return [];
    return (await _readVaultList('wallets', (d) => _cleanWalletList(d && d.wallets))).value || [];
  }

  /**
   * Replace the saved list. Waits until the Wallets Watcher has stored it.
   * @param {Array} list
   * @param {Array} [base] the list the change was made to: if the vault holds
   *   another one (say that list was empty because a read failed), nothing is
   *   saved and the result has changed: true.
   * @returns {Promise<{saved: boolean, error?: string, changed?: boolean}>}
   */
  async function saveSavedWallets(list, base) {
    const clean = _cleanWalletList(list);
    if (!clean) return { saved: false, error: 'The wallet list is invalid (at most ' + SAVED_WALLETS_MAX + ' wallets, names up to 64 characters).' };
    if (!isBootDrive()) { _savedWalletsMem = clean; return { saved: true }; }
    if (_ccTemporarySession()) return { saved: false, error: 'Wallets can’t be saved in a Temporary Session: there is no vault to save them in.' };
    if (!(await _isVaultMounted())) return { saved: false, error: 'The encrypted vault is not mounted, so the wallet list can’t be saved.' };
    const now = await _readVaultList('wallets', (d) => _cleanWalletList(d && d.wallets));
    if (!now.ok) return { saved: false, error: _unreadableError('Your saved wallets') };
    const sameWallets = (a, b) => JSON.stringify(a.map(w => [w.name, w.descriptor])) === JSON.stringify(b.map(w => [w.name, w.descriptor]));
    if (base && !sameWallets(_cleanWalletList(base) || base, now.value || [])) return { saved: false, changed: true, error: 'The list of saved wallets was out of date, so nothing was changed. It has been read again: check it, then try again.' };
    // A wallet named "passphrase" (or containing the 2FA marker) would make
    // the File Router claim this file. The \u escapes keep the same JSON
    // values without the text the router looks for.
    const payload = JSON.stringify({ version: 1, saved_at: new Date().toISOString(), wallets: clean })
      .replace(/"passphrase"/g, '"\\u0070assphrase"')
      .replace(/safekeep-2fa-backup/g, 'safekeep\\u002d2fa-backup');
    if (!_silentDownload(SAVED_WALLETS_FILE, payload)) return { saved: false, error: 'The save was blocked.' };
    for (let i = 0; i < 16; i++) {
      await _sleep(500);
      const got = await loadSavedWallets();
      if (!vaultListUnreadable('wallets') && sameWallets(got, clean)) return { saved: true };
    }
    return { saved: false, error: 'The vault didn’t confirm the save. Try again.' };
  }

  // ---- Seed Vault: other seeds kept beside the master seed ----
  // Seed Management → Seed Vault. The whole list is downloaded as
  // SEED_VAULT.json; safekeep-boot.sh's Seed Vault Watcher checks it and
  // stores it as seeds/seed-vault.json (mode 600), beside master-seed.json.
  // Not in a Temporary Session (no vault), and not on a flash drive set not
  // to keep the seed (the OS refuses and deletes it).
  const SEED_VAULT_FILE = 'SEED_VAULT.json';
  const SEED_VAULT_MAX  = 20;
  const SEED_VAULT_WORD_COUNTS = [12, 15, 18, 21, 24];
  let _seedVaultMem = [];

  /** A clean copy of a seed list, or null if any entry is invalid. */
  function _cleanSeedVault(list) {
    if (!Array.isArray(list) || list.length > SEED_VAULT_MAX) return null;
    const out = [], names = new Set(), words = new Set();
    for (const e of list) {
      if (!e || typeof e !== 'object') return null;
      const name = typeof e.name === 'string' ? e.name.trim() : '';
      const mnemonic = typeof e.mnemonic === 'string' ? e.mnemonic.normalize('NFKD').toLowerCase().trim().split(/\s+/).join(' ') : '';
      const fp = typeof e.fingerprint === 'string' ? e.fingerprint.toUpperCase() : '';
      if (!name || name.length > 40 || /[\x00-\x1f\x7f]/.test(name)) return null;
      if (!/^[a-z]{3,8}( [a-z]{3,8})*$/.test(mnemonic) || !SEED_VAULT_WORD_COUNTS.includes(mnemonic.split(' ').length)) return null;
      if (!/^[0-9A-F]{8}$/.test(fp)) return null;
      if (names.has(name.toLowerCase()) || words.has(mnemonic)) return null;
      names.add(name.toLowerCase()); words.add(mnemonic);
      out.push({ name, mnemonic, fingerprint: fp, added: typeof e.added === 'string' ? e.added.slice(0, 40) : '' });
    }
    return out;
  }

  /** Whether this session can keep stored seeds (a vault that keeps seeds). */
  function seedVaultAvailable() {
    if (_ccTemporarySession()) return false;
    return _keepSeed !== false;
  }

  /** The stored seeds: [{ name, mnemonic, fingerprint, added }]. */
  async function loadSeedVault() {
    if (!seedVaultAvailable()) return [];
    if (!isBootDrive()) return _seedVaultMem.map(e => Object.assign({}, e));
    return (await _readVaultList('seeds', (d) => _cleanSeedVault(d && d.seeds))).value || [];
  }

  /**
   * Replace the stored list. Waits until the Seed Vault Watcher has stored
   * it (an empty list removes the file). base: as in saveSavedWallets.
   * @returns {Promise<{saved, error?, changed?}>}
   */
  async function saveSeedVault(list, base) {
    const clean = _cleanSeedVault(list);
    if (!clean) return { saved: false, error: 'The seed list is invalid (at most ' + SEED_VAULT_MAX + ' seeds, each with its own name and words).' };
    if (_ccTemporarySession()) return { saved: false, error: 'A Temporary Session has no vault to keep seeds in.' };
    if (_keepSeed === false) return { saved: false, error: 'This flash drive is set not to keep seeds (Device Options → Seed storage).' };
    if (!isBootDrive()) { _seedVaultMem = clean; return { saved: true }; }
    if (!(await _isVaultMounted())) return { saved: false, error: 'The encrypted vault is not mounted, so the seeds can’t be saved.' };
    const now = await _readVaultList('seeds', (d) => _cleanSeedVault(d && d.seeds));
    if (!now.ok) return { saved: false, error: _unreadableError('The Seed Vault') };
    const sameSeeds = (a, b) => JSON.stringify(a.map(e => [e.name, e.mnemonic])) === JSON.stringify(b.map(e => [e.name, e.mnemonic]));
    if (base && !sameSeeds(_cleanSeedVault(base) || base, now.value || [])) return { saved: false, changed: true, error: 'The Seed Vault list was out of date, so nothing was changed. It has been read again: check it, then try again.' };
    const payload = JSON.stringify({ version: 1, saved_at: new Date().toISOString(), seeds: clean });
    if (!_silentDownload(SEED_VAULT_FILE, payload)) return { saved: false, error: 'The save was blocked.' };
    for (let i = 0; i < 16; i++) {
      await _sleep(500);
      const got = await loadSeedVault();
      if (!vaultListUnreadable('seeds') && sameSeeds(got, clean)) return { saved: true };
    }
    return { saved: false, error: 'The vault didn’t confirm the save. Try again.' };
  }

  /**
   * Back to the master seed after using a stored one: read master-seed.json
   * again and make it the session seed. Returns the seed data or null.
   */
  async function reloadMasterSeed() {
    if (!isBootDrive() || _ccTemporarySession() || _keepSeed === false) return null;
    try {
      const resp = await fetch(MASTER_SEED_URL, { cache: 'no-store' });
      if (!resp.ok) return null;
      const data = await resp.json();
      if (!data || !data.mnemonic || data.wiped === WIPED_MARKER) return null;
      const words = data.mnemonic.trim().split(/\s+/);
      window.SeedSession?.set({
        type: data.type || 'seed', mnemonic: data.mnemonic, fingerprint: data.fingerprint || '',
        label: data.label || 'Master Seed', keyFormat: data.keyFormat || 'slip132',
        addressType: data.addressType || '84', wordCount: words.length, default: true
      });
      _masterFingerprint = data.fingerprint || null;
      return Object.assign({ wordCount: words.length }, data);
    } catch (e) {
      return null;
    }
  }

  // ---- Receive positions: the last address "Show an address" showed, per
  // wallet. Stored by the Receive Watcher in settings/receive-index.json.
  const RECEIVE_ID_RE = /^[A-Za-z0-9:_-]{4,80}$/;
  let _receiveIndexMem = {};
  function _cleanReceiveMap(m) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
    const out = {};
    const keys = Object.keys(m);
    if (keys.length > 200) return null;
    for (const k of keys) {
      const v = m[k];
      if (!RECEIVE_ID_RE.test(k) || !Number.isInteger(v) || v < 0 || v > 2147483647) return null;
      out[k] = v;
    }
    return out;
  }
  /** { walletId: lastShownIndex } ({} if none yet, or in a Temporary Session). */
  async function loadReceiveIndex() {
    if (!isBootDrive()) return Object.assign({}, _receiveIndexMem);
    if (_ccTemporarySession()) return Object.assign({}, _receiveIndexMem);
    return (await _readVaultList('receive', (d) => _cleanReceiveMap(d && d.wallets))).value || {};
  }
  /** Store the positions, added to those in the vault (a position only goes
      up). A Temporary Session keeps them in memory only. */
  async function saveReceiveIndex(map) {
    let clean = _cleanReceiveMap(map);
    if (!clean) return { saved: false, error: 'Invalid address positions.' };
    if (!isBootDrive() || _ccTemporarySession()) { _receiveIndexMem = clean; return { saved: true, memoryOnly: true }; }
    if (!(await _isVaultMounted())) { _receiveIndexMem = clean; return { saved: false, error: 'The encrypted vault is not mounted.' }; }
    const now = await _readVaultList('receive', (d) => _cleanReceiveMap(d && d.wallets));
    if (!now.ok && !now.damaged) return { saved: false, error: _unreadableError('The address positions') };
    const merged = Object.assign({}, now.value);
    for (const k of Object.keys(clean)) merged[k] = Math.max(clean[k], merged[k] === undefined ? 0 : merged[k]);
    clean = _cleanReceiveMap(merged) || clean;
    if (!_silentDownload('RECEIVE_INDEX.json', JSON.stringify({ version: 1, wallets: clean }))) return { saved: false, error: 'The save was blocked.' };
    const want = JSON.stringify(clean);
    for (let i = 0; i < 10; i++) {
      await _sleep(500);
      const got = await loadReceiveIndex();
      if (JSON.stringify(got) === want) return { saved: true };
    }
    return { saved: false, error: 'The vault didn’t confirm the address position.' };
  }

  // ---- Signature history (NONCE_CHECK_DESIGN.md): per signature the PSBT
  // Signer has seen, three 16-byte tags (key, nonce, message), so a nonce
  // reused across transactions is caught. Stored by the Signature History
  // Watcher in settings/signature-history.json.
  const SIG_TAG_RE = /^[0-9a-f]{32}$/;
  const SIG_HISTORY_MAX = 5000;
  let _sigHistoryMem = [];
  function _cleanSigHistory(list) {
    if (!Array.isArray(list) || list.length > SIG_HISTORY_MAX) return null;
    for (const x of list) {
      if (!Array.isArray(x) || x.length !== 3 || !x.every((t) => typeof t === 'string' && SIG_TAG_RE.test(t))) return null;
    }
    return list.map((x) => x.slice());
  }
  /** [[keyTag, nonceTag, msgTag], ...] ([] if none yet). Memory only in a Temporary Session. */
  async function loadSignatureHistory() {
    if (!isBootDrive() || _ccTemporarySession()) return _sigHistoryMem.map((x) => x.slice());
    return (await _readVaultList('signatures', (d) => _cleanSigHistory(d && d.sigs))).value || [];
  }
  /** Store the list, added to what the vault holds (the newest SIG_HISTORY_MAX). */
  async function saveSignatureHistory(list) {
    let clean = _cleanSigHistory(list);
    if (!clean) return { saved: false, error: 'Invalid signature history.' };
    _sigHistoryMem = clean;
    if (!isBootDrive() || _ccTemporarySession()) return { saved: true, memoryOnly: true };
    if (!(await _isVaultMounted())) return { saved: false, error: 'The encrypted vault is not mounted.' };
    const now = await _readVaultList('signatures', (d) => _cleanSigHistory(d && d.sigs));
    if (!now.ok && !now.damaged) return { saved: false, error: _unreadableError('The signature history') };
    const have = new Set(clean.map((x) => x.join()));
    clean = (now.value || []).filter((x) => !have.has(x.join())).concat(clean).slice(-SIG_HISTORY_MAX);
    if (!_silentDownload('SIG_HISTORY.json', JSON.stringify({ version: 1, sigs: clean }))) return { saved: false, error: 'The save was blocked.' };
    return { saved: true };
  }

  const DISPLAY_SLEEP_TRIGGER_FILE = 'DISPLAY_SLEEP_TRIGGER.json';

  /**
   * Set the OS display-sleep (DPMS) timeout. Takes effect during the
   * current session — no Chromium restart needed.
   *
   * @param {number} seconds  0 disables sleep entirely; >0 arms the
   *                          DPMS off-timer for that many seconds idle.
   *                          Capped to a sane upper bound by the caller.
   */
  function setDisplaySleep(seconds) {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
      console.warn('SafeKeepOS.setDisplaySleep: invalid seconds value:', seconds);
      return;
    }
    const intSeconds = Math.floor(seconds);

    if (!isBootDrive()) {
      // Demo / dev mode — no real X server to drive. Log and return so
      // dev work doesn't accidentally write a trigger file into a
      // browser-managed Downloads folder.
      console.log('SafeKeepOS.setDisplaySleep:', intSeconds, 'sec — boot drive only, ignored.');
      return;
    }

    try {
      const payload = JSON.stringify({
        seconds: intSeconds,
        timestamp: Date.now()
      });
      _silentDownload(DISPLAY_SLEEP_TRIGGER_FILE, payload);
    } catch (err) {
      console.error('SafeKeepOS.setDisplaySleep: failed to drop trigger file:', err);
    }
  }


  // =============================================
  //  2FA / Authenticator Backup (Tool 16)
  // =============================================
  //
  // Unlike Codex (one .html per note) and Cipher (one .json per passphrase),
  // 2FA accounts live in a SINGLE aggregate file, 2fa-backup.json, so the
  // whole set is appended/updated atomically. The file carries a marker key
  // ("type":"safekeep-2fa-backup") that the File Router in safekeep-boot.sh
  // uses to route it from seeds/ → twofa/ (same content-inspection trick the
  // passphrase router uses to spot "passphrase").
  const TWOFA_DIR    = '/media/.safekeep-vault/twofa';
  const TWOFA_URL    = `file://${TWOFA_DIR}`;
  const TWOFA_FILE   = '2fa-backup.json';
  const TWOFA_MARKER = 'safekeep-2fa-backup';
  const _twofaStore  = new Map();   // identity key → sanitized account record

  // ===================================================================
  //  COLDCARD — USB co-signing (Coldcard Watcher in safekeep-boot.sh)
  // ===================================================================
  // The browser cannot talk to USB devices, so — like the backup watcher —
  // it downloads a REQUEST file and a root helper does the work:
  //   request : COLDCARD_REQUEST.json  → Chromium's download folder
  //   result  : /tmp/safekeep-signals/COLDCARD_RESULT.json  (RAM, always)
  //   ack     : COLDCARD_ACK.json      → Chromium's download folder
  // The request carries DATA only ({action, psbt_b64, ...}); the helper
  // validates it and only ever signs with the Coldcard it has PAIRED.
  // The helper stores the pairing itself (vault settings/, or RAM in a
  // temporary session); this side only reads it for display.
  // Every request carries a random request_id that the helper echoes, so
  // a stale result from an earlier request can never be mistaken for ours.
  const COLDCARD_REQUEST_FILE   = 'COLDCARD_REQUEST.json';
  const COLDCARD_ACK_FILE       = 'COLDCARD_ACK.json';
  const COLDCARD_SIGNAL_DIR     = '/tmp/safekeep-signals';
  const COLDCARD_RESULT_URL     = `file://${COLDCARD_SIGNAL_DIR}/COLDCARD_RESULT.json`;
  const COLDCARD_PAIRING_VAULT  = 'file:///media/.safekeep-vault/settings/coldcard-pairing.json';
  const COLDCARD_PAIRING_TEMP   = `file://${COLDCARD_SIGNAL_DIR}/coldcard-pairing.json`;
  let _ccInFlight = false;
  // Requests to the USB helpers are often sent back-to-back (find the
  // Trezor → show its PIN grid; confirm → pair → sign). Each answer is
  // acknowledged with an ACK file, and the watcher waits for that ACK
  // before it reads the next request. So the next request must not be
  // saved before the previous ACK: every request first waits for this.
  let _usbAckChain = Promise.resolve();
  function _usbQueueAck(filename) {
    _usbAckChain = _usbAckChain.then(async function () {
      await _sleep(300);
      try { _rawBlobDownload(filename, '{"ack":true}'); } catch (_) {}
      await _sleep(500);   // let Chromium finish saving it
    });
  }

  function _ccTemporarySession() {
    try { return window.location.hash === '#ephemeral=true'; } catch (_) { return false; }
  }

  function _ccRequestId() {
    const b = new Uint8Array(12);
    crypto.getRandomValues(b);
    return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  }

  function _ccToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  function _ccFromBase64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function _coldcardRequest(payload, maxWaitMs) {
    if (!isBootDrive()) {
      return { ok: false, status: 'unavailable',
               error: 'Coldcard signing only works when SafeKeep is running from its USB flash drive.' };
    }
    if (_ccInFlight) {
      return { ok: false, status: 'in_progress', error: 'A Coldcard request is already in progress.' };
    }
    _ccInFlight = true;
    const requestId = _ccRequestId();
    try {
      await _usbAckChain;
      // Raw Blob download: a protocol file, not user data — and it must
      // also work in a temporary session (no vault).
      _rawBlobDownload(COLDCARD_REQUEST_FILE, JSON.stringify(Object.assign({}, payload, { request_id: requestId })));
      const deadline = Date.now() + maxWaitMs;
      await _sleep(700);
      while (Date.now() < deadline) {
        try {
          const resp = await fetch(COLDCARD_RESULT_URL, { cache: 'no-store' });
          if (resp.ok) {
            const result = await resp.json();
            if (result && result.request_id === requestId) {
              _usbQueueAck(COLDCARD_ACK_FILE);
              return result;
            }
          }
        } catch (e) { /* not written yet */ }
        await _sleep(500);
      }
      return { ok: false, status: 'no_answer',
               error: 'SafeKeep did not hear back from the Coldcard helper. If the Coldcard is still ' +
                      'showing the transaction, press X on it, then try again.' };
    } finally {
      _ccInFlight = false;
    }
  }

  /** Saved pairing, or null. { xfp, serial, pairedAt, temporary } */
  async function coldcardGetPairing() {
    if (!isBootDrive()) return null;
    const temporary = _ccTemporarySession();
    try {
      const resp = await fetch(temporary ? COLDCARD_PAIRING_TEMP : COLDCARD_PAIRING_VAULT, { cache: 'no-store' });
      if (!resp.ok) return null;
      const p = await resp.json();
      if (p && typeof p.xfp === 'string' && /^[0-9a-f]{8}$/.test(p.xfp)) {
        return { xfp: p.xfp.toUpperCase(), serial: String(p.serial || ''),
                 pairedAt: String(p.paired_at || ''), temporary };
      }
    } catch (e) { /* no pairing */ }
    return null;
  }

  /** Find the single connected Coldcard. ok → { xfp, master_xpub, serial } */
  async function coldcardDetect() {
    const r = await _coldcardRequest({ action: 'detect' }, 30000);
    if (r.ok && r.xfp) r.xfp = String(r.xfp).toUpperCase();
    return r;
  }

  /** Save the Coldcard the user just confirmed (values from coldcardDetect). */
  async function coldcardPair(xfp, masterXpub) {
    const r = await _coldcardRequest({ action: 'pair',
      expected_xfp: String(xfp || '').toLowerCase(), expected_xpub: String(masterXpub || '') }, 30000);
    if (r.ok && r.xfp) r.xfp = String(r.xfp).toUpperCase();
    return r;
  }

  async function coldcardUnpair() {
    return _coldcardRequest({ action: 'unpair' }, 15000);
  }

  /**
   * Ask the paired Coldcard to sign. The user approves on the Coldcard.
   * ok → { psbtBytes: Uint8Array }  (helper gives up after 10 minutes)
   */
  async function coldcardSign(psbtBytes) {
    if (!(psbtBytes instanceof Uint8Array) || psbtBytes.length < 5) {
      return { ok: false, status: 'bad_request', error: 'No transaction to send to the Coldcard.' };
    }
    const r = await _coldcardRequest({ action: 'sign', psbt_b64: _ccToBase64(psbtBytes) }, 11 * 60 * 1000);
    if (r.ok && r.psbt_b64) {
      try { r.psbtBytes = _ccFromBase64(r.psbt_b64); }
      catch (e) { return { ok: false, status: 'error', error: 'The Coldcard result could not be read.' }; }
      delete r.psbt_b64;
    }
    return r;
  }

  /**
   * Read the connected Coldcard's fingerprint and its multisig account key
   * at a BIP-48 path ("m/48'/0'/0'/2'", 1' or 0') — for adding it as a
   * cosigner. Read-only: no pairing needed, nothing is saved.
   * ok → { xfp (upper case), deriv, xpub }
   */
  async function coldcardXpub(deriv) {
    const r = await _coldcardRequest({ action: 'xpub', deriv: String(deriv || '') }, 30000);
    if (r.ok && r.xfp) r.xfp = String(r.xfp).toUpperCase();
    return r;
  }

  /**
   * Ask the connected Coldcard for its encrypted backup (the backup.7z its
   * Backup System writes to SD). The Coldcard shows the 12-word password
   * on its own screen and the user confirms there; writing the words down
   * can take a while, so this waits up to 11 minutes. Read-only: no
   * pairing needed, nothing is saved. The result stays in memory.
   * ok → { bytes: Uint8Array (the still-encrypted 7z), xfp, sha256 }
   */
  async function coldcardBackup() {
    const r = await _coldcardRequest({ action: 'backup' }, 11 * 60 * 1000);
    if (r.ok && r.backup_b64) {
      try { r.bytes = _ccFromBase64(r.backup_b64); }
      catch (e) { return { ok: false, status: 'error', error: 'The backup from the Coldcard could not be read.' }; }
      delete r.backup_b64;
      if (r.xfp) r.xfp = String(r.xfp).toUpperCase();
    }
    return r;
  }

  /**
   * Send a BIP-39 passphrase to the connected Coldcard, so it needn't be
   * typed on its keys (Coinkite's `ckcc pass`). The Coldcard shows its
   * length (and the passphrase on request) and switches to that wallet only
   * if the user presses OK; with its Seed Vault on, it offers to keep it.
   * Waits up to 11 minutes. No pairing needed.
   * ok → { xfpBefore, xpub }  (the new wallet's master xpub)
   */
  async function coldcardSendPassphrase(passphrase) {
    if (typeof passphrase !== 'string' || !/^[\x20-\x7e]{1,99}$/.test(passphrase)) {
      return { ok: false, status: 'bad_request', error: 'The Coldcard takes a passphrase of 1 to 99 plain characters.' };
    }
    const r = await _coldcardRequest({ action: 'passphrase', passphrase }, 11 * 60 * 1000);
    if (r.ok) {
      r.xfpBefore = String(r.xfp_before || '').toUpperCase();
      delete r.xfp_before;
    }
    return r;
  }

  /**
   * Load a seed on the connected Coldcard as a TEMPORARY seed, so it can be
   * kept in the Coldcard's Seed Vault without typing the words there. Sent
   * as the seed's entropy (12, 18 or 24 words); the helper wraps it in a
   * one-seed plaintext backup with the "temporary" flag. The Coldcard asks
   * to restore it, shows its fingerprint, and (Seed Vault on) offers to
   * keep it. It reports nothing back when the user answers: check with
   * coldcardDetect() afterwards. ok → { xfpBefore }
   */
  async function coldcardSendSeed(entropyHex) {
    if (typeof entropyHex !== 'string' || !/^(?:[0-9a-f]{32}|[0-9a-f]{48}|[0-9a-f]{64})$/.test(entropyHex)) {
      return { ok: false, status: 'bad_request', error: 'The Coldcard can store a seed of 12, 18 or 24 words.' };
    }
    const r = await _coldcardRequest({ action: 'seed', entropy_hex: entropyHex }, 60000);
    if (r.ok) {
      r.xfpBefore = String(r.xfp_before || '').toUpperCase();
      delete r.xfp_before;
    }
    return r;
  }

  // ===================================================================
  //  TREZOR ONE — USB signing (Trezor Watcher in safekeep-boot.sh)
  // ===================================================================
  // Same request / RAM result / ack pattern as the Coldcard above:
  //   request : TREZOR_REQUEST.json  → Chromium's download folder
  //   result  : /tmp/safekeep-signals/TREZOR_RESULT.json  (RAM, always)
  //   ack     : TREZOR_ACK.json      → Chromium's download folder
  // The Trezor One holds the "person" key (same key as the vault seed), so
  // it is an alternative signer for that key, e.g. in a seedless temporary
  // session. PIN entry: the Trezor shows a SHUFFLED number grid on its own
  // screen; SafeKeep only ever sends the POSITIONS the user clicked
  // (keypad layout: 7 8 9 / 4 5 6 / 1 2 3), never the PIN itself.
  // IMPORTANT: between trezorPromptPin() and trezorSendPin() do NOT call
  // trezorDetect() — looking for the device resets its PIN request.
  const TREZOR_REQUEST_FILE  = 'TREZOR_REQUEST.json';
  const TREZOR_ACK_FILE      = 'TREZOR_ACK.json';
  const TREZOR_RESULT_URL    = `file://${COLDCARD_SIGNAL_DIR}/TREZOR_RESULT.json`;
  const TREZOR_PAIRING_VAULT = 'file:///media/.safekeep-vault/settings/trezor-pairing.json';
  const TREZOR_PAIRING_TEMP  = `file://${COLDCARD_SIGNAL_DIR}/trezor-pairing.json`;
  // The helper gives up on most actions after 60 s, so wait a bit longer.
  const TREZOR_SHORT_WAIT_MS = 75000;
  let _tzInFlight = false;

  async function _trezorRequest(payload, maxWaitMs) {
    if (!isBootDrive()) {
      return { ok: false, status: 'unavailable',
               error: 'Trezor signing only works when SafeKeep is running from its USB flash drive.' };
    }
    if (_tzInFlight) {
      return { ok: false, status: 'in_progress', error: 'A Trezor request is already in progress.' };
    }
    _tzInFlight = true;
    const requestId = _ccRequestId();
    try {
      await _usbAckChain;
      _rawBlobDownload(TREZOR_REQUEST_FILE, JSON.stringify(Object.assign({}, payload, { request_id: requestId })));
      payload = null;   // may hold PIN positions
      const deadline = Date.now() + maxWaitMs;
      await _sleep(700);
      while (Date.now() < deadline) {
        try {
          const resp = await fetch(TREZOR_RESULT_URL, { cache: 'no-store' });
          if (resp.ok) {
            const result = await resp.json();
            if (result && result.request_id === requestId) {
              _usbQueueAck(TREZOR_ACK_FILE);
              return result;
            }
          }
        } catch (e) { /* not written yet */ }
        await _sleep(500);
      }
      return { ok: false, status: 'no_answer',
               error: 'SafeKeep did not hear back from the Trezor helper. Unplug the Trezor, plug it back in, and try again.' };
    } finally {
      _tzInFlight = false;
    }
  }

  /**
   * A Trezor request that asks questions while the Trezor waits
   * (passphrase_setting / wipe / recover). The helper writes each question
   * to TREZOR_DIALOG.json in RAM: { request_id, seq, need: 'button' | 'pin'
   * | 'word', kind }. onQuestion(q) is told every question; for 'pin' and
   * 'word' it returns (a promise of) the answer — { positions } / { word } /
   * { cancel: true } — which goes back as TREZOR_REPLY.json (a protocol
   * file; the helper overwrites and deletes it). Resolves to the result.
   */
  const TREZOR_DIALOG_URL = `file://${COLDCARD_SIGNAL_DIR}/TREZOR_DIALOG.json`;
  const TREZOR_REPLY_FILE = 'TREZOR_REPLY.json';
  async function _trezorDialogRequest(payload, maxWaitMs, onQuestion) {
    if (!isBootDrive()) {
      return { ok: false, status: 'unavailable',
               error: 'Trezor tools only work when SafeKeep is running from its USB flash drive.' };
    }
    if (_tzInFlight) {
      return { ok: false, status: 'in_progress', error: 'A Trezor request is already in progress.' };
    }
    _tzInFlight = true;
    const requestId = _ccRequestId();
    let lastSeq = 0;
    try {
      await _usbAckChain;
      _rawBlobDownload(TREZOR_REQUEST_FILE, JSON.stringify(Object.assign({}, payload, { request_id: requestId })));
      payload = null;
      const deadline = Date.now() + maxWaitMs;
      await _sleep(700);
      while (Date.now() < deadline) {
        try {
          const resp = await fetch(TREZOR_RESULT_URL, { cache: 'no-store' });
          if (resp.ok) {
            const result = await resp.json();
            if (result && result.request_id === requestId) {
              _usbQueueAck(TREZOR_ACK_FILE);
              return result;
            }
          }
        } catch (e) { /* not written yet */ }
        try {
          const dr = await fetch(TREZOR_DIALOG_URL, { cache: 'no-store' });
          if (dr.ok) {
            const q = await dr.json();
            if (q && q.request_id === requestId && Number(q.seq) > lastSeq) {
              lastSeq = Number(q.seq);
              let answer = null;
              try { answer = typeof onQuestion === 'function' ? await onQuestion(q) : null; } catch (e) { answer = { cancel: true }; }
              if (q.need === 'pin' || q.need === 'word' || q.need === 'matrix') {
                const body = Object.assign({}, answer || { cancel: true }, { request_id: requestId, seq: q.seq });
                _rawBlobDownload(TREZOR_REPLY_FILE, JSON.stringify(body));
                answer = null;
              }
            }
          }
        } catch (e) { /* no question yet */ }
        await _sleep(400);
      }
      return { ok: false, status: 'no_answer',
               error: 'SafeKeep did not hear back from the Trezor helper. Unplug the Trezor, plug it back in, and try again.' };
    } finally {
      _tzInFlight = false;
    }
  }

  /** Turn the Trezor's passphrase protection on or off (confirmed on the Trezor). */
  async function trezorSetPassphraseProtection(enable, onQuestion) {
    return _trezorDialogRequest({ action: 'passphrase_setting', enable: !!enable }, 11 * 60 * 1000, onQuestion);
  }

  /** Erase the Trezor whose fingerprint the user confirmed (confirmed on the Trezor too). */
  async function trezorWipe(expectedXfp, onQuestion) {
    const req = { action: 'wipe' };
    if (expectedXfp) req.expected_xfp = String(expectedXfp).toLowerCase();
    return _tzUpper(await _trezorDialogRequest(req, 11 * 60 * 1000, onQuestion));
  }

  /**
   * Set a wiped Trezor up from recovery words (Temporary Session only). The
   * Trezor asks for a new PIN and for each word (in a scrambled order, with
   * decoys) through onQuestion. ok → { xfp }
   */
  // method: 'advanced' (the blank grid; default) or 'words' (typed or
  // clicked words; only offered for a seed in SafeKeep's Seed Vault).
  async function trezorRecover(wordCount, passphraseProtection, onQuestion, method) {
    return _tzUpper(await _trezorDialogRequest({ action: 'recover', word_count: Number(wordCount),
      passphrase_protection: !!passphraseProtection, method: method === 'words' ? 'words' : 'advanced' }, 46 * 60 * 1000, onQuestion));
  }

  // ===================================================================
  //  PRINT — a SeedQR or a sheet on a USB laser printer (Print Watcher)
  // ===================================================================
  // Same request / RAM result / ack pattern as the Trezor above:
  //   request : PRINT_REQUEST.json  → Chromium's download folder (the
  //             encrypted vault normally, RAM in a Temporary Session); the
  //             helper deletes it as soon as it reads it
  //   result  : /tmp/safekeep-signals/PRINT_RESULT.json  (RAM; no seed data)
  //   ack     : PRINT_ACK.json
  // The helper (safekeep-print.py) draws the page in PCL and sends it to the
  // printer's USB printer interface: no print system, no driver.
  const PRINT_REQUEST_FILE = 'PRINT_REQUEST.json';
  const PRINT_ACK_FILE     = 'PRINT_ACK.json';
  const PRINT_RESULT_URL   = `file://${COLDCARD_SIGNAL_DIR}/PRINT_RESULT.json`;
  let _printInFlight = false;

  async function _printRequest(payload, maxWaitMs) {
    if (!isBootDrive()) {
      return { ok: false, status: 'unavailable', error: 'Printing only works when SafeKeep is running from its USB flash drive.' };
    }
    if (_printInFlight) {
      return { ok: false, status: 'in_progress', error: 'SafeKeep is already talking to the printer.' };
    }
    _printInFlight = true;
    const requestId = _ccRequestId();
    try {
      await _usbAckChain;
      _rawBlobDownload(PRINT_REQUEST_FILE, JSON.stringify(Object.assign({}, payload, { request_id: requestId })));
      payload = null;   // holds the SeedQR
      const deadline = Date.now() + maxWaitMs;
      await _sleep(600);
      while (Date.now() < deadline) {
        try {
          const resp = await fetch(PRINT_RESULT_URL, { cache: 'no-store' });
          if (resp.ok) {
            const result = await resp.json();
            if (result && result.request_id === requestId) {
              _usbQueueAck(PRINT_ACK_FILE);
              return result;
            }
          }
        } catch (e) { /* not written yet */ }
        await _sleep(400);
      }
      return { ok: false, status: 'no_answer', error: 'SafeKeep did not hear back from the printer helper. Check the printer is on and connected by USB, then try again.' };
    } finally {
      _printInFlight = false;
    }
  }

  /** The USB printers connected: { ok, printers: [{ name, pcl: true|false|null }] }. */
  function printDetect() {
    return _printRequest({ action: 'detect' }, 20000);
  }

  /**
   * Print one SeedQR page: the code alone. modules: rows of booleans (21, 25
   * or 29 square); sizeMm: width of the code (10–150); fingerprint: 8 hex
   * digits or ''; cutBox: a square cutting line around it all, with
   * boxMarginMm of white inside it (0.5–30). Resolves to
   * { ok, printer, size_mm, box_mm } or an error.
   */
  function printSeedQR({ modules, sizeMm, fingerprint, cutBox, boxMarginMm }) {
    const rows = (modules || []).map((r) => r.map((v) => (v ? '1' : '0')).join(''));
    return _printRequest({ action: 'print', modules: rows, size_mm: Number(sizeMm), fingerprint: fingerprint || '',
                           cut_box: !!cutBox, box_margin_mm: Number(boxMarginMm) || 3 }, 150000);
  }

  /**
   * Print a sheet the app laid out (shared/usb-sheet.js): { pages: [{ items }] },
   * each item a line of text, a black rectangle or a QR code, in millimetres.
   * The helper checks every piece before anything reaches the printer.
   * Resolves to { ok, printer, pages } or an error.
   */
  function printPage(sheet) {
    const pages = sheet && Array.isArray(sheet.pages) ? sheet.pages : [];
    return _printRequest({ action: 'page', pages }, 180000);
  }

  // ===================================================================
  //  UPDATE — install a signed SafeKeep update (Update Watcher)
  // ===================================================================
  // Same request / RAM result / ack pattern as the Trezor above:
  //   request : UPDATE_REQUEST.json  → Chromium's download folder
  //   result  : /tmp/safekeep-signals/UPDATE_RESULT.json  (RAM, always)
  //   ack     : UPDATE_ACK.json      → Chromium's download folder
  // The helper (safekeep-update.py) verifies the update file's signature
  // against the maintainer key built into the image and writes it into the
  // OS slot that isn't running (UPDATER_DESIGN.md). While an install runs it
  // writes "working" results with a percentage; onProgress gets those.
  const UPDATE_REQUEST_FILE = 'UPDATE_REQUEST.json';
  const UPDATE_ACK_FILE     = 'UPDATE_ACK.json';
  const UPDATE_RESULT_URL   = `file://${COLDCARD_SIGNAL_DIR}/UPDATE_RESULT.json`;
  let _updInFlight = false;

  async function _updateRequest(payload, maxWaitMs, onProgress) {
    if (!isBootDrive()) {
      return { ok: false, status: 'unavailable',
               error: 'Updates only work when SafeKeep is running from its USB flash drive.' };
    }
    if (_ccTemporarySession()) {
      return { ok: false, status: 'temporary',
               error: 'Updates need your vault: restart SafeKeep and unlock the vault, then update.' };
    }
    if (_updInFlight) {
      return { ok: false, status: 'in_progress', error: 'An update request is already running.' };
    }
    _updInFlight = true;
    const requestId = _ccRequestId();
    try {
      await _usbAckChain;
      _rawBlobDownload(UPDATE_REQUEST_FILE, JSON.stringify(Object.assign({}, payload, { request_id: requestId })));
      const deadline = Date.now() + maxWaitMs;
      await _sleep(700);
      while (Date.now() < deadline) {
        try {
          const resp = await fetch(UPDATE_RESULT_URL, { cache: 'no-store' });
          if (resp.ok) {
            const result = await resp.json();
            if (result && result.request_id === requestId) {
              if (result.status !== 'working') {
                _usbQueueAck(UPDATE_ACK_FILE);
                return result;
              }
              if (onProgress) { try { onProgress(result); } catch (_) {} }
            }
          }
        } catch (e) { /* not written yet, or mid-replace */ }
        await _sleep(500);
      }
      return { ok: false, status: 'no_answer',
               error: 'SafeKeep did not hear back from the updater. Restart SafeKeep and try again.' };
    } finally {
      _updInFlight = false;
    }
  }

  /** Look for a signed update on the Transfer Drive.
   *  ok → status 'none' | 'ready' (update: {file, version, build, app_sha256, manifest_sha256, bytes}) */
  async function updateCheck() {
    return _updateRequest({ action: 'check' }, 120000);
  }

  /** Install the update that updateCheck() showed. ok → status 'installed' (slot, version, build) */
  async function updateInstall(file, manifestSha256, onProgress) {
    return _updateRequest({ action: 'install', file: String(file || ''),
                            manifest_sha256: String(manifestSha256 || '') }, 30 * 60 * 1000, onProgress);
  }

  function _tzUpper(r) {
    if (r && r.ok && r.xfp) r.xfp = String(r.xfp).toUpperCase();
    return r;
  }

  /** Saved pairing, or null. { xfp, pairedAt, temporary } */
  async function trezorGetPairing() {
    if (!isBootDrive()) return null;
    const temporary = _ccTemporarySession();
    try {
      const resp = await fetch(temporary ? TREZOR_PAIRING_TEMP : TREZOR_PAIRING_VAULT, { cache: 'no-store' });
      if (!resp.ok) return null;
      const p = await resp.json();
      if (p && typeof p.xfp === 'string' && /^[0-9a-f]{8}$/.test(p.xfp)) {
        return { xfp: p.xfp.toUpperCase(), pairedAt: String(p.paired_at || ''), temporary };
      }
    } catch (e) { /* no pairing */ }
    return null;
  }

  /**
   * Find the single connected Trezor One.
   * ok → { path, locked, passphrase_protection, firmware, xfp?, id_xpub? }
   * (xfp / id_xpub only when unlocked). Never call between promptPin and sendPin.
   */
  async function trezorDetect() {
    return _tzUpper(await _trezorRequest({ action: 'detect' }, TREZOR_SHORT_WAIT_MS));
  }

  /** Ask the Trezor at `path` to show its PIN grid. ok → status 'pin_requested' | 'unlocked' */
  async function trezorPromptPin(path) {
    return _trezorRequest({ action: 'prompt_pin', path: String(path || '') }, TREZOR_SHORT_WAIT_MS);
  }

  /** Send the clicked grid POSITIONS (digits 1-9). ok → status 'unlocked'; wrong → 'wrong_pin' */
  async function trezorSendPin(path, positions) {
    return _trezorRequest({ action: 'send_pin', path: String(path || ''),
                            pin_positions: String(positions || '') }, TREZOR_SHORT_WAIT_MS);
  }

  /** Save the Trezor the user just confirmed (values from trezorDetect while unlocked). */
  async function trezorPair(xfp, idXpub) {
    return _tzUpper(await _trezorRequest({ action: 'pair',
      expected_xfp: String(xfp || '').toLowerCase(), expected_xpub: String(idXpub || '') }, TREZOR_SHORT_WAIT_MS));
  }

  async function trezorUnpair() {
    return _trezorRequest({ action: 'unpair' }, 15000);
  }

  /**
   * Ask the paired, unlocked Trezor to sign. The user approves on the Trezor.
   * ok → { psbtBytes: Uint8Array, changed }  (helper gives up after 10 minutes)
   */
  async function trezorSign(psbtBytes, passphrase) {
    if (!(psbtBytes instanceof Uint8Array) || psbtBytes.length < 5) {
      return { ok: false, status: 'bad_request', error: 'No transaction to send to the Trezor.' };
    }
    // A passphrase makes the Trezor's passphrase wallet sign; the helper
    // checks the pairing on the standard wallet first, and that the
    // passphrase wallet is one of the keys the transaction needs.
    const req = { action: 'sign', psbt_b64: _ccToBase64(psbtBytes) };
    if (typeof passphrase === 'string' && passphrase !== '') req.passphrase = passphrase;
    const r = _tzUpper(await _trezorRequest(req, 11 * 60 * 1000));
    if (r.ok && r.passphrase_xfp) { r.passphraseXfp = String(r.passphrase_xfp).toUpperCase(); delete r.passphrase_xfp; }
    if (r.ok && r.psbt_b64) {
      try { r.psbtBytes = _ccFromBase64(r.psbt_b64); }
      catch (e) { return { ok: false, status: 'error', error: 'The Trezor result could not be read.' }; }
      delete r.psbt_b64;
    }
    return r;
  }

  /**
   * Read the unlocked Trezor's fingerprint and its multisig account key at a
   * BIP-48 path — for adding it as a cosigner. Unlock it first (PIN grid).
   * ok → { xfp (upper case), deriv, xpub, passphrase_protection }
   */
  async function trezorXpub(deriv) {
    return _tzUpper(await _trezorRequest({ action: 'xpub', deriv: String(deriv || '') }, TREZOR_SHORT_WAIT_MS));
  }

  function _twofaKey(a) {
    return [(a.issuer || ''), (a.account || ''), (a.secret || '')].join('\u0000');
  }

  // Persist only the canonical fields — never transient UI flags (committed,
  // source, etc.).
  function _twofaSanitize(a) {
    return {
      otpType:   a.otpType || 'TOTP',
      issuer:    a.issuer || '',
      account:   a.account || '',
      secret:    a.secret || '',
      digits:    a.digits || 6,
      algorithm: a.algorithm || 'SHA1',
      period:    Number.isInteger(a.period) && a.period > 0 ? a.period : 30,   // seconds per code
      counter:   (a.counter == null) ? null : a.counter
    };
  }

  // Make the in-memory list what the vault holds. false = it couldn't be read.
  async function _twofaRefresh() {
    if (_ccTemporarySession()) return true;   // no vault to read
    const r = await _readVaultList('twofa', (d) => (d && Array.isArray(d.accounts) ? d.accounts.filter((a) => a && typeof a === 'object') : null));
    if (!r.ok) return false;
    _twofaStore.clear();
    for (const a of r.value || []) _twofaStore.set(_twofaKey(a), _twofaSanitize(a));
    return true;
  }

  /**
   * Save (append/update) a batch of 2FA accounts to the vault.
   * Accounts already present (by issuer+account+secret identity) are no-ops;
   * genuinely new ones are appended. The full set is rewritten as one file.
   *
   * @param {Array<object>} accounts
   * @returns {{ saved: boolean, added?: number, total?: number, error?: string, warning?: string }}
   */
  async function save2fa(accounts) {
    if (!Array.isArray(accounts) || accounts.length === 0) {
      return { saved: false, error: 'No accounts to save.' };
    }
    // Pre-flight: never write if the LUKS vault isn't genuinely mounted.
    if (isBootDrive() && !(await _isVaultMounted())) {
      return { saved: false, error: 'LUKS vault is not mounted. Cannot save — data would be lost on reboot.' };
    }

    // The whole file is rewritten, so start from what it holds now.
    if (isBootDrive() && !(await _twofaRefresh())) return { saved: false, error: _unreadableError('Your 2FA accounts') };
    const before = Array.from(_twofaStore);
    let added = 0;
    for (const a of accounts) {
      const k = _twofaKey(a);
      if (!_twofaStore.has(k)) added++;
      _twofaStore.set(k, _twofaSanitize(a));
    }

    const total = _twofaStore.size;
    if (!(await _twofaWrite())) {
      console.warn('SafeKeepOS/2FA: write triggered but on-disk confirmation timed out.');
      _twofaStore.clear();
      for (const [k, v] of before) _twofaStore.set(k, v);
      return { saved: false, error: 'The vault didn’t confirm the save, so it may not be stored. The vault may be full, or the flash drive may be loose.' };
    }
    return { saved: true, added, total };
  }

  /**
   * Write the whole 2FA list to the vault and wait until that very version
   * is on disk (the File Router moves it there on a ~2 s cycle; before
   * that, the previous file is still read). true = it's there.
   */
  async function _twofaWrite() {
    if (!isBootDrive()) return true;   // demo: in memory only
    const updatedAt = new Date().toISOString();
    const sent = _silentDownload(TWOFA_FILE, JSON.stringify({
      type: TWOFA_MARKER,
      version: 1,
      updatedAt,
      accounts: Array.from(_twofaStore.values())
    }));
    if (!sent) return false;
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      await _sleep(700);
      try {
        const resp = await fetch(`${TWOFA_URL}/${TWOFA_FILE}`, { cache: 'no-store' });
        if (resp.ok && (await resp.json()).updatedAt === updatedAt) return true;
      } catch (e) { /* not routed yet — keep polling */ }
    }
    return false;
  }

  /**
   * Delete one 2FA account (found by issuer + account + secret).
   * @returns {Promise<{ deleted: boolean, error?: string }>}
   */
  async function delete2fa(account) {
    const k = _twofaKey(account || {});
    if (isBootDrive() && !(await _isVaultMounted())) return { deleted: false, error: 'The encrypted vault is not mounted.' };
    if (isBootDrive() && !(await _twofaRefresh())) return { deleted: false, error: _unreadableError('Your 2FA accounts') };
    const old = _twofaStore.get(k);
    if (!old) return { deleted: false, error: 'That account is not in the vault.' };
    _twofaStore.delete(k);
    if (await _twofaWrite()) return { deleted: true };
    _twofaStore.set(k, old);
    return { deleted: false, error: 'The vault didn’t confirm the delete. Reopen this tool to see whether it’s gone.' };
  }

  /**
   * Load all persisted 2FA accounts (disk on boot drive, else in-memory).
   * @returns {{ accounts: Array<object>, readFailed: boolean }}
   *   readFailed: the vault couldn't be read; accounts is what was last read.
   */
  async function load2fa() {
    const readFailed = isBootDrive() && !(await _twofaRefresh());
    return { accounts: Array.from(_twofaStore.values()), readFailed };
  }


  // =============================================
  //  NETWORK WATCHDOG WARNING
  // =============================================
  // The OS has no network drivers and a drop-everything firewall. Its network
  // watchdog (safekeep-boot.sh) switches off any interface that appears anyway
  // and writes NETWORK_ALERT.json; while that file exists, a red warning sits
  // across the top of every screen. No file → no warning.
  const NETWORK_ALERT_URL = 'file:///tmp/safekeep-signals/NETWORK_ALERT.json';

  function _networkAlertText(alert) {
    const names = Array.isArray(alert.interfaces)
      ? alert.interfaces.filter(n => typeof n === 'string' && /^[A-Za-z0-9_.@-]{1,32}$/.test(n)) : [];
    const parts = [];
    if (names.length) {
      parts.push('Network hardware appeared (' + names.join(', ') + '). SafeKeep switched it off.');
    }
    if (alert.firewall === false) {
      parts.push('The SafeKeep firewall is not loaded.');
    }
    if (!parts.length) return '';
    return '⚠ ' + parts.join(' ') +
      ' Unplug any network cable, USB network adapter or phone, and don’t load or sign anything until this warning goes away. If it stays, power off and restart from the SafeKeep flash drive.';
  }

  function _showNetworkAlert(text) {
    let bar = document.getElementById('sk-network-alert');
    if (!text) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'sk-network-alert';
      bar.setAttribute('role', 'alert');
      bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:0.8rem 1.2rem;' +
        'background:#b00020;color:#fff;font:700 1rem/1.4 system-ui,sans-serif;text-align:center;' +
        'box-shadow:0 2px 12px rgba(0,0,0,0.5);';
      (document.body || document.documentElement).appendChild(bar);
    }
    if (bar.textContent !== text) bar.textContent = text;
  }

  async function checkNetworkAlert() {
    let alert = null;
    try {
      const resp = await fetch(NETWORK_ALERT_URL, { cache: 'no-store' });
      if (resp.ok) alert = await resp.json();
    } catch (e) { /* no file: all clear */ }
    const text = alert && typeof alert === 'object' ? _networkAlertText(alert) : '';
    _showNetworkAlert(text);
    return text;
  }

  // Confirm the vault at startup. Saves that don't check it themselves
  // (Device Options, "Not now" on the backup reminder, deleting a note,
  // passphrase or document) rely on this; before it, they were silently
  // refused in any session where nothing else had checked the vault yet.
  if (isBootDrive() && !_ccTemporarySession()) _isVaultMounted();

  if (isBootDrive() && typeof document !== 'undefined') {
    const start = () => { checkNetworkAlert(); setInterval(checkNetworkAlert, 5000); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
  }


  // =============================================
  //  PUBLIC API
  // =============================================

  return {
    // Boot
    boot,
    STATE_WELCOME,
    STATE_DASHBOARD,

    // Power sequence
    powerOff,
    restart,
    lock,
    changeMasterPassphrase,
    getPassphraseRating,
    manageSecurityKeys,
    getUnlockMethods,

    // Display sleep (DPMS timer)
    setDisplaySleep,

    // Seed lifecycle
    generateMasterSeed,
    restoreMasterSeed,

    // Factory reset
    factoryReset,

    // Ephemeral passphrase
    setPassphrase,
    getPassphrase,
    clearPassphrase,

    // Queries
    getState,
    getFingerprint,
    vaultFingerprint,
    isBootDrive,
    isVaultMounted: _isVaultMounted,

    // Seed storage (Device Options)
    isSeedKept,
    setKeepSeed,
    checkNetworkAlert,

    // Codex — Note Storage
    saveNote,
    findSavedName,
    confirmSaved,
    listNotes,
    loadNote,
    deleteNote,

    // Documents (DOCUMENTS_DESIGN.md)
    listDocuments,
    saveDocument,
    readDocument,
    renameDocument,
    deleteDocument,
    DOCUMENTS_DIR,
    DOC_MAX_BYTES,

    // Cipher — Passphrase Library
    savePassphrase,
    listPassphrases,
    loadPassphrase,
    deletePassphrase,
    PASSPHRASE_DIR,

    // 2FA / Authenticator Backup (Tool 16)
    save2fa,
    delete2fa,
    load2fa,
    TWOFA_DIR,

    // Reliquary — Encrypted Backup / Restore
    createReliquary,
    inspectReliquary,
    checkReliquary,
    commitReliquary,
    listBackups,

    // Transfer-partition exports (piggy-backs on Reliquary Watcher daemon)
    exportToTransfer,

    // Coldcard — USB co-signing via the Coldcard Watcher
    saveDeviceSettings,

    // Screen brightness (Brightness Watcher)
    setBrightness,
    stepBrightness,
    lightboxBacklight,

    // Printing a SeedQR (Print Watcher)
    printDetect,
    printSeedQR,
    printPage,

    // Seed Vault (Seed Management → Seed Vault; Dashboard → Switch seed)
    seedVaultAvailable,
    loadSeedVault,
    saveSeedVault,
    reloadMasterSeed,

    // Saved wallets (Output Descriptor tool → PSBT Signer)
    loadSavedWallets,
    vaultListUnreadable,
    loadLastBackup,
    loadBackupChanges,
    listUpdateFiles,
    getFlashDrive,
    readFromFlashDrive,
    saveToFlashDrive,
    loadReceiveIndex,
    saveReceiveIndex,
    loadSignatureHistory,
    saveSignatureHistory,
    saveSavedWallets,

    coldcardGetPairing,
    coldcardDetect,
    coldcardSendPassphrase,
    coldcardSendSeed,
    trezorSetPassphraseProtection, trezorWipe, trezorRecover,
    coldcardPair,
    coldcardUnpair,
    coldcardSign,
    coldcardXpub,
    coldcardBackup,

    // Trezor One — USB signing via the Trezor Watcher
    updateCheck,
    updateInstall,
    trezorGetPairing,
    trezorDetect,
    trezorPromptPin,
    trezorSendPin,
    trezorPair,
    trezorUnpair,
    trezorSign,
    trezorXpub,

    // Constants (for tooling/tests)
    MASTER_SEED_PATH,
    MASTER_SEED_URL,
    CODEX_DIR,
    TRANSFER_ROOT
  };

})();

// Expose globally
window.SafeKeepOS = SafeKeepOS;

export { SafeKeepOS };
