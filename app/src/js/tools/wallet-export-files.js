// Build the canonical Coldcard "Generic JSON" wallet-export object from
// raw seed bytes. Produces the exact shape Specter Desktop, Sparrow,
// Nunchuk, and Coldcard's own importer accept: top-level metadata
// (`chain`, `xfp`, master `xpub`, `account`) plus a SINGLE `bipNN`
// sub-block matching the user's Address Type selection.
//
// Why single-block: Specter's keystore-intent parser walks the file
// looking for the script type to bind to. A multi-block file containing
// bip44+bip49+bip84+bip86 simultaneously confuses that parser (and on
// some builds trips schema validation on the bip86 entry, since older
// Specter releases predate Taproot support). Coldcard itself emits all
// four blocks because its export reflects the device's full key tree;
// SafeKeep's UI captures explicit user intent through the Address Type
// dropdown, so we honor that intent rather than dumping every variant.
//
// `pathType` selects the sub-block: '84' → bip84 (p2wpkh, native segwit),
// '49' → bip49 (p2sh-p2wpkh, nested), '44' → bip44 (p2pkh, legacy),
// '86' → bip86 (p2tr, taproot — emitted as a standalone block).
//
// Schema reference: Coldcard firmware/docs/generic-wallet-export.md.
// Top-level master `xpub` is always the plain BIP-32 xpub at m so a
// parser can recover the key origin without guessing version bytes.
//
// Returns the JS object (NOT serialized) so callers can stringify with
// whatever indentation they prefer.
function _armBuildCanonicalColdcardJson(seedBytes, btcSigner, HDKey, accountNum, pathType) {
    if (typeof accountNum !== 'number') accountNum = 0;
    // Default to native-segwit if caller omits — every modern import
    // path SafeKeep ships defaults to BIP-84.
    if (typeof pathType !== 'string' || !pathType) pathType = '84';
    var STANDARD_VB = { private: 0x0488ade4, public: 0x0488b21e };
    // SLIP-132 version bytes — matches existing arm_deriveWallet table.
    var SLIP132_VB = {
        '44': { private: 0x0488ade4, public: 0x0488b21e }, // xpub
        '49': { private: 0x049d7878, public: 0x049d7cb2 }, // ypub
        '84': { private: 0x04b2430c, public: 0x04b24746 }, // zpub
        '86': { private: 0x0488ade4, public: 0x0488b21e }  // xpub (taproot)
    };
    // Whether each script type has a distinct SLIP-132 prefix. bip44 and
    // bip86 use the standard xpub bytes, so emitting `_pub` would just
    // duplicate `xpub` — we omit it instead, matching Coldcard's output.
    var HAS_SLIP132 = { '44': false, '49': true, '84': true, '86': false };

    function fpHex(node) {
        return node.fingerprint.toString(16).padStart(8, '0').toUpperCase();
    }

    function firstAddrFor(pathType, accountNodeStd) {
        // First receive address at <account>/0/0. @scure/bip32's
        // .derive() requires the path to start with "m/", which when
        // called on a non-master node means "descend from here".
        // Wrapped in a try so a single broken script type never
        // blocks the whole export.
        try {
            var child = accountNodeStd.derive('m/0/0');
            if (pathType === '84') return btcSigner.p2wpkh(child.publicKey).address;
            if (pathType === '49') return btcSigner.p2sh(btcSigner.p2wpkh(child.publicKey)).address;
            if (pathType === '44') return btcSigner.p2pkh(child.publicKey).address;
            if (pathType === '86') return btcSigner.p2tr(child.publicKey.slice(1, 33)).address;
        } catch (_e) { /* fall through */ }
        return '';
    }

    function buildSection(pathType, name) {
        // BIP-44/49/84/86 path is m/<purpose>'/<coin>'/<account>'.
        // Mainnet coin=0; account chosen by caller (default 0).
        var path = "m/" + pathType + "'/0'/" + accountNum + "'";

        var stdMaster  = HDKey.fromMasterSeed(seedBytes, STANDARD_VB);
        var slipMaster = HDKey.fromMasterSeed(seedBytes, SLIP132_VB[pathType]);
        var accStd     = stdMaster.derive(path);
        var accSlip    = slipMaster.derive(path);

        var section = {
            name:  name,
            deriv: path,
            xpub:  accStd.publicExtendedKey,
            xfp:   fpHex(accStd),
            first: firstAddrFor(pathType, accStd)
        };
        // Only emit _pub when SLIP-132 actually re-encodes the key.
        // Inserted after `xpub` so JSON.stringify(...,2) keeps the
        // canonical Coldcard field order: name, deriv, xpub, _pub, xfp, first.
        if (HAS_SLIP132[pathType]) {
            section = {
                name:  section.name,
                deriv: section.deriv,
                xpub:  section.xpub,
                _pub:  accSlip.publicExtendedKey,
                xfp:   section.xfp,
                first: section.first
            };
        }
        return section;
    }

    var stdMaster = HDKey.fromMasterSeed(seedBytes, STANDARD_VB);

    // Map the UI's pathType to the Coldcard JSON section key + script
    // name. Anything outside the four supported types defaults to
    // native segwit (the dropdown's default) rather than throwing —
    // an unfamiliar value at the export boundary should still produce
    // a valid file.
    var SECTION_BY_TYPE = {
        '44': { key: 'bip44', name: 'p2pkh' },
        '49': { key: 'bip49', name: 'p2sh-p2wpkh' },
        '84': { key: 'bip84', name: 'p2wpkh' },
        '86': { key: 'bip86', name: 'p2tr' }
    };
    var picked = SECTION_BY_TYPE[pathType] || SECTION_BY_TYPE['84'];

    var out = {
        chain:   'BTC',
        xfp:     fpHex(stdMaster),
        xpub:    stdMaster.publicExtendedKey,
        account: accountNum
    };
    out[picked.key] = buildSection(pathType in SECTION_BY_TYPE ? pathType : '84', picked.name);

    // ---- BIP-352 / BIP-392 Silent Payment watch key (additive) ----
    // SP watch wallets don't use an xpub tree: they need the PRIVATE scan key
    // (m/352'/<coin>'/<account>'/1'/0) plus the PUBLIC spend key
    // (m/352'/<coin>'/<account>'/0'/0), bundled into a Bech32m spscan… string.
    // Purely additive: any failure (e.g. SP module not loaded) is swallowed so
    // the core Coldcard JSON is never affected.
    try {
        var SP = (typeof window !== 'undefined') ? window.SilentPayments : null;
        if (SP && typeof SP.encodeSpscan === 'function') {
            var spAcct      = "m/352'/0'/" + accountNum + "'";
            var spScanNode  = stdMaster.derive(spAcct + "/1'/0"); // scan: private
            var spSpendNode = stdMaster.derive(spAcct + "/0'/0"); // spend: public
            if (spScanNode && spScanNode.privateKey && spSpendNode && spSpendNode.publicKey) {
                var spscanStr  = SP.encodeSpscan(spScanNode.privateKey, spSpendNode.publicKey);
                var spFp       = fpHex(stdMaster).toLowerCase(); // descriptor origins are lowercase
                var spBirthday = 840000; // recent block height (hardcoded for now)
                out.bip352 = {
                    deriv:      spAcct,
                    descriptor: "sp([" + spFp + "/352'/0'/" + accountNum + "']" + spscanStr + ", " + spBirthday + ")",
                    spscan:     spscanStr,
                    path:       spAcct,
                    birthday:   spBirthday,
                    name:       "SafeKeep SP"
                };
            }
        }
    } catch (spErr) {
        console.log('[ARM] bip352 SP export skipped: ' + (spErr && spErr.message ? spErr.message : spErr));
    }

    return out;
}

// Live-state helper: re-derives the Coldcard JSON profile from the
// CURRENT SeedSession + Armory DOM inputs (passphrase, derivation,
// wallet-type) at call time. Used by `arm_downloadColdcardJson` so
// the exported file always reflects the active seed/passphrase
// combination rather than whatever happens to be sitting in the
// `#arm-xpub` display (which could be stale if the user navigated
// away and back, or if the async derivation hasn't repainted yet).
//
// Returns: { fingerprint: '<8-hex-lowercase>', jsonText: '<pretty>' }
// Throws on missing seed / crypto libs / unsupported config.
async function arm_computeColdcardSnapshot() {
    const session = window.SeedSession?.get();
    const mnemonic = _armOverrideMnemonic || (session && session.mnemonic);
    if (!mnemonic) throw new Error('No active seed loaded.');

    const { bip39, HDKey, btcSigner } = window.BtcMath || {};
    if (!bip39 || !HDKey || !btcSigner) throw new Error('Crypto libraries not available.');

    // Read DOM inputs at call time — never captured into closures.
    const passphrase = _armPassphrase();
    const pathType   = document.getElementById('arm-derivation').value;
    const walletType = document.getElementById('arm-wallet-type').value;
    const isMulti    = walletType === 'multi';

    const seedBytes = await bip39.mnemonicToSeed(mnemonic, passphrase);

    // Master fingerprint from the standard-version-bytes master node —
    // this is the value the user sees in the Armory header and that
    // every coordinator needs to match PSBT bip32_derivation entries.
    const STANDARD_VB = { private: 0x0488ade4, public: 0x0488b21e };
    const masterStd = HDKey.fromMasterSeed(seedBytes, STANDARD_VB);
    const fingerprint = masterStd.fingerprint.toString(16).padStart(8, '0').toLowerCase();

    let jsonObj, derivationKey;

    if (isMulti) {
        // BIP-48 multi-sig case: Coldcard's multisig export keeps a
        // single bip48_<N> section keyed by script type. We add the
        // canonical chain/account/master-xpub/xfp top-level fields so
        // Specter's parser doesn't fall back to defaults.
        const slip132Multi = {
            '84': { private: 0x02aa7a99, public: 0x02aa7ed3 }, // Zpub
            '49': { private: 0x0295b005, public: 0x0295b43f }, // Ypub
            '44': { private: 0x0488ade4, public: 0x0488b21e }, // xpub
            '86': { private: 0x0488ade4, public: 0x0488b21e }  // xpub
        };
        const versionBytes = slip132Multi[pathType];
        if (!versionBytes) throw new Error('Unsupported derivation type: ' + pathType);
        const bip48Suffix = { '44': "0'", '49': "1'", '84': "2'", '86': "2'" };
        const basePath = "m/48'/0'/0'/" + bip48Suffix[pathType];
        const slipMaster = HDKey.fromMasterSeed(seedBytes, versionBytes);
        const stdAccount = masterStd.derive(basePath);
        const slipAccount = slipMaster.derive(basePath);
        const sectionKey = 'bip48_' + ({ '44': '0', '49': '1', '84': '2', '86': '2' }[pathType] || '2');
        const sectionName = ({ '84': 'p2wsh', '49': 'p2sh-p2wsh', '44': 'p2sh', '86': 'p2tr' })[pathType] || 'p2wsh';

        jsonObj = {
            chain:   'BTC',
            xfp:     fingerprint.toUpperCase(),
            xpub:    masterStd.publicExtendedKey,
            account: 0
        };
        const section = {
            name:  sectionName,
            deriv: basePath,
            xpub:  stdAccount.publicExtendedKey,
            xfp:   stdAccount.fingerprint.toString(16).padStart(8, '0').toUpperCase()
        };
        // Only emit _pub when SLIP-132 actually re-encodes the key.
        if (pathType === '84' || pathType === '49') {
            jsonObj[sectionKey] = {
                name:  section.name,
                deriv: section.deriv,
                xpub:  section.xpub,
                _pub:  slipAccount.publicExtendedKey,
                xfp:   section.xfp
            };
        } else {
            jsonObj[sectionKey] = section;
        }
        derivationKey = sectionKey;
    } else {
        // Single-sig: emit ONLY the bipNN sub-block matching the
        // active Address Type dropdown (84 → bip84, 49 → bip49, etc.).
        // Specter's keystore intent parser binds a Coldcard import to
        // a single script type, and including all four sections at once
        // confused that resolver (with bip86 also tripping schema
        // validation on older Specter builds). The top-level
        // chain/xfp/master-xpub/account fields are always present.
        jsonObj = _armBuildCanonicalColdcardJson(seedBytes, btcSigner, HDKey, 0, pathType);
        derivationKey = 'bip' + pathType;
    }

    // Surface the abbreviated derivation key (e.g. 'bip84', 'bip48_2')
    // so callers can build account-specific filenames. A single seed can
    // export multiple wallet structures, and the filename is the only
    // disambiguator the user sees in their transfer-drive listing.
    return {
        fingerprint:   fingerprint,
        derivationKey: derivationKey,
        jsonText:      JSON.stringify(jsonObj, null, 2)
    };
}

// Download the currently-active Coldcard-style JSON profile.
//
// State-safety guarantee: the payload is re-derived from the LIVE
// SeedSession + Armory DOM inputs at click time (via
// `arm_computeColdcardSnapshot`), NOT read from `#arm-xpub`'s text
// content. This prevents stale-closure / stale-DOM bugs where a
// file saved after switching seeds would otherwise contain the
// previously-active seed's xpub.
//
// Filename: `<FINGERPRINT>-<DERIVATION>-<KEY_FORMAT>.json` where
// KEY_FORMAT is derived from the LIVE Key Format dropdown at click
// time (via _armKeyFormatToSuffix). This downloader is reached for
// the four dropdown values that share the canonical SLIP-132 generic
// JSON body — coldcard_json (HWW), descriptor_text (BIP-380),
// slip132 (SLIP-132), bip380 (BIP-32) — and Task #148 makes each of
// them produce a UNIQUE filename so flipping the dropdown between
// any two of them and re-downloading no longer silently overwrites
// the previous export. The body schema itself is unchanged: still
// the canonical SLIP-132 generic-export accepted by Coldcard /
// Specter / Sparrow / Nunchuk / etc.
// The derivation segment matches the uppercased top-level key inside
// the JSON payload (`BIP44`, `BIP49`, `BIP84`, `BIP86`, `BIP48_0`,
// `BIP48_1`, `BIP48_2`) so a single seed can export multiple account
// structures without overwriting the previous file. It still classifies
// as `.json` → 'export' in the Archive UI.
//
// On the SafeKeep OS boot drive, this routes through
// `SafeKeepOS.exportToTransfer`, which dispatches a trigger file to
// the Reliquary Watcher daemon. The daemon writes the JSON directly
// to the persistent transfer partition (/media/safekeep-transfer/...
// dynamically resolved to the actual USB mount). This is the same
// daemon-exec pathway that encrypted .7z archives take — so the
// JSON lands in the exact place Nunchuk's file-import expects it,
// NOT in Chromium's default download directory (which points into
// the encrypted vault's seeds/ folder or, failing that, tmpfs).
//
// Off the boot drive (Mac dev builds / website demo), this falls
// back to a standard browser Blob download so the xpub JSON still
// reaches the user's Downloads folder for manual handling.

// ──────────────────────────────────────────────────────────────────────
// Task #147 — Filename helpers (single source of truth)
// ──────────────────────────────────────────────────────────────────────
//
// Every JSON export filename is built from three live inputs (read at
// click time, not cached on page load):
//
//   <FINGERPRINT>-<DERIVATION>-<KEY_FORMAT>.json
//
//   FINGERPRINT  upper-cased master XFP (8 hex chars)
//   DERIVATION   abbreviated wallet path: BIP84 / BIP49 / BIP44 / BIP86
//                for single-sig, BIP48_2 / BIP48_1 / BIP48_0 for the
//                multi-sig BIP-48 sub-types
//   KEY_FORMAT   suffix that matches the user's CURRENT Key Format
//                dropdown selection — bug fix for #122/#148: previously
//                four dropdown options ('coldcard_json', 'descriptor_text',
//                'slip132', 'bip380') ALL routed to arm_downloadColdcardJson
//                with a hardcoded 'SLIP-132' suffix, so flipping the
//                dropdown between any two of those and re-downloading
//                produced identical filenames and silently overwrote
//                the prior export. The suffix table below makes every
//                dropdown option produce a UNIQUE filename, while the
//                file body remains the canonical SLIP-132 generic JSON
//                for the four schema-less options (text-only formats
//                still need a JSON fallback for second-coordinator
//                imports — see the dispatcher comment below).
//
// Suffix mapping deliberately matches each dropdown LABEL semantically:
//   slip132          → SLIP-132        (label: "SLIP-132 (zpub / ypub / xpub)")
//   bip380           → BIP-32          (label: "BIP-32 Standard (xpub only)")
//   descriptor_text  → BIP-380         (label: "BIP-380")
//   coldcard_json    → HWW             (label: "Hardware Wallet JSON")
//   nunchuk_json     → HWW-MINIMAL     (label: "Hardware Wallet JSON (Minimal)")
//   electrum_json    → BIP-32-WATCH    (label: "BIP-32 Watch-Only JSON")
//
// All six are pairwise distinct, so any (fingerprint × derivation ×
// dropdown) tuple lands on a different file.
function _armKeyFormatToSuffix(keyFormat) {
    switch (keyFormat) {
        case 'slip132':              return 'SLIP-132';
        case 'bip380':               return 'BIP-32';
        case 'descriptor_text':      return 'BIP-380';
        case 'key_origin':           return 'KEY-ORIGIN';
        case 'coldcard_json':        return 'HWW';
        case 'nunchuk_json':         return 'HWW-MINIMAL';
        case 'electrum_json':        return 'BIP-32-WATCH';
        case 'electrum_coldcard_json': return 'ELECTRUM-CC'; // Coldcard-mimic Electrum JSON (ckcc_xfp + ckcc_xpub)
        default:                     return 'EXPORT';       // future-proof default
    }
}

// Strict filename composer. `snapshot` is the live { fingerprint,
// derivationKey, jsonText } produced by one of the arm_compute*Snapshot()
// helpers; `keyFormat` is the LIVE value of the #arm-key-format
// dropdown read at click time. Every call returns a freshly-assembled
// string — no module-level caching, no closure capture.
function _armBuildExportFilename(snapshot, keyFormat) {
    const fpHex    = (snapshot && snapshot.fingerprint ? snapshot.fingerprint : '').toUpperCase();
    const derivTag = (snapshot && snapshot.derivationKey ? snapshot.derivationKey : '').toUpperCase();
    const suffix   = _armKeyFormatToSuffix(keyFormat);
    // Spec: <fingerprint>-<derivation>-<key format>.json. Derivation is
    // the ONLY optional segment — defense-in-depth so a future helper
    // change that drops derivationKey doesn't crash the export. The
    // suffix is always present (helper above never returns empty).
    return derivTag
        ? fpHex + '-' + derivTag + '-' + suffix + '.json'
        : fpHex + '-' + suffix + '.json';
}

// ──────────────────────────────────────────────────────────────────────
// Unified Download dispatcher + shared Transfer Drive routing helper
// ──────────────────────────────────────────────────────────────────────
//
// The action button row beneath the xpub <pre> shows ONE "Download JSON"
// button universally, regardless of Key Format. This dispatcher reads
// the active Key Format and routes to the correct format-specific
// downloader. For text-only formats (slip132 plain xpub, BIP-32 xpub,
// BIP-380 descriptor) there's no dedicated wallet-export schema, so we
// fall back to writing the canonical Coldcard "Generic JSON" file —
// which is the format the broadest set of receiving wallets accept.
//
// Why a fallback at all (rather than disabling the button for text
// formats): user testing showed that someone exporting the bracket
// descriptor for one wallet often ALSO needs the canonical JSON for a
// second coordinator on the same hardware. Putting the JSON one click
// away — instead of forcing them to flip the dropdown — saves a step
// without compromising the primary share they're seeing on screen.
async function arm_downloadActiveExport() {
    // Read the current Key Format dropdown value FRESH on every click —
    // no stale-closure bug, no early binding. Every dispatch decision
    // below is made off this single live read of `<select#arm-key-format>`.
    const keyFormatEl = document.getElementById('arm-key-format');
    const keyFormat   = keyFormatEl ? keyFormatEl.value : 'coldcard_json';

    // Explicit dispatch switch — one named branch per Key Format option,
    // so the routing is unambiguous and a future format addition is a
    // visible code change rather than a silent fall-through.
    //
    //   nunchuk_json    → MINIMAL hardware-wallet JSON builder
    //   electrum_json   → BIP-32 watch-only keystore builder
    //   coldcard_json   ┐
    //   descriptor_text │  → canonical SLIP-132 generic-export builder
    //   slip132         │     (text-only formats share this schema as a
    //   bip380          ┘     one-click fallback so the button is still
    //                         useful when the live <pre> is plain xpub
    //                         or a bracket descriptor)
    if (keyFormat === 'nunchuk_json') {
        return arm_downloadNunchukJson();
    }
    if (keyFormat === 'electrum_json') {
        return arm_downloadElectrumWallet();
    }
    if (keyFormat === 'electrum_coldcard_json') {
        return arm_downloadElectrumColdcardJson();
    }
    if (keyFormat === 'coldcard_json'   ||
        keyFormat === 'descriptor_text' ||
        keyFormat === 'slip132'         ||
        keyFormat === 'bip380') {
        return arm_downloadColdcardJson();
    }

    // Unknown / future Key Format — fall through to the canonical schema
    // rather than silently doing nothing. Keeps the button useful even if
    // a new option is added without updating this dispatcher.
    return arm_downloadColdcardJson();
}

// Layered Transfer Drive routing.
// Single source of truth for "where does this exported file land?".
// All three xpub-export downloaders (Coldcard / Nunchuk / Electrum)
// funnel through this helper so the strict-routing policy can't drift
// between formats.
//
// Routing tiers, tried in order:
//   1. Boot-drive build (live SafeKeep OS USB):
//      `SafeKeepOS.exportToTransfer(filename, text)` dispatches a
//      trigger file to the Reliquary Watcher daemon, which writes the
//      payload to the unencrypted transfer partition mount (resolved
//      dynamically — typically /media/safekeep-transfer/<UUID>/). This
//      bypasses Chromium's DownloadDirectory policy entirely so the
//      file never lands inside the encrypted vault or tmpfs.
//
//   2. Web-based / Mac dev build with a mounted Transfer Drive:
//      `window.vaultTransferDriveHandle` is the FileSystemDirectoryHandle
//      the user picked via the Mount Transfer Drive button on the
//      dashboard. We write through the modern File System Access API
//      directly to that mount — same code path the rest of the app
//      (psbt save, courier, archive, file transfer hub) uses for
//      consistency. After write we kick `archive_refresh()` so the
//      Archive UI shows the new file immediately.
//
//   3. Web-based build, no mounted drive, FSA `showSaveFilePicker`
//      available: open the picker with `suggestedName` set to our
//      computed filename and `startIn: 'documents'` so the dialog
//      doesn't open in a hostile default (downloads/tmpfs). This is
//      the closest we can get to "default save dir = Transfer Drive"
//      without an actual handle. The user picks a destination; we
//      surface a clear warning that the Transfer Drive is the
//      protected path.
//
//   4. Last resort: legacy `<a download>` Blob anchor. Used only when
//      the runtime has neither SafeKeepOS, a mounted handle, nor FSA
//      support (older Safari, ancient Firefox). The user gets an
//      explicit "Transfer Drive not mounted — file went to your
//      browser's default downloads folder" warning so they know the
//      file is NOT in the protected location.
//
// Returns true on a successful write of any tier; false on cancel or
// error. The helper handles all `showStatus` messaging itself so
// callers stay short.

// Task #149 — unique-filename resolver for the mounted-FSA tier.
//
// Probes `dirHandle` for `desiredName`; if a file already exists at
// that name, walks a numeric counter (-1, -2, ..., up to 9999) until
// a free slot is found. Returns the first free name. If the loop
// somehow runs to its bound (pathological — would mean the user has
// downloaded the same export 9,999 times), falls back to a millisecond
// timestamp suffix so the write still succeeds with a guaranteed-unique
// name rather than overwriting silently. The probe uses create:false
// so we never accidentally create the file we're testing for.
async function _armResolveUniqueFilename(dirHandle, desiredName) {
    if (!dirHandle || typeof dirHandle.getFileHandle !== 'function') {
        return desiredName;
    }
    const dot   = desiredName.lastIndexOf('.');
    const stem  = (dot >= 0) ? desiredName.slice(0, dot)  : desiredName;
    const ext   = (dot >= 0) ? desiredName.slice(dot)     : '';

    // Fast path: the requested name is free.
    try {
        await dirHandle.getFileHandle(desiredName, { create: false });
        // existed → fall through to counter walk
    } catch (e) {
        if (e && e.name === 'NotFoundError') return desiredName;
        // Any other error (security, type mismatch) — surface by
        // returning the original; caller's create:true will throw with
        // the real reason and propagate to its own catch.
        return desiredName;
    }

    for (let i = 1; i < 10000; i++) {
        const candidate = stem + '-' + i + ext;
        try {
            await dirHandle.getFileHandle(candidate, { create: false });
            // existed → keep walking
        } catch (e) {
            if (e && e.name === 'NotFoundError') return candidate;
            return candidate; // see comment above
        }
    }

    // Astronomical case: 9,999 collisions. Fall back to timestamp.
    return stem + '-' + Date.now() + ext;
}

// ---- After a download: offer to send it with the Courier ----
// The exported file usually goes on to an online computer or phone. Offer
// the Courier right there (as the Backup screen does after Export Backup),
// sending the text just written, so nothing is read back from the drive.
var _armLastExport = null;

function _armOfferCourier(name, text) {
    var box = document.getElementById('arm-courier-offer');
    if (!box || !name || typeof text !== 'string') return;
    _armLastExport = { name: String(name), text: text };
    box.innerHTML =
        '<div class="arm-courier-offer-title">Saved to the Transfer Drive</div>' +
        '<div class="arm-courier-offer-file">' + _psbtEscape(String(name)) + '</div>' +
        '<p>Ready to send it to your online computer or phone? The Courier plays it as an animated QR code; receive it with the Courier Tool at safekeepbitcoin.com. No cables, and nothing touches the internet from here.</p>' +
        '<div class="arm-courier-offer-btns">' +
        '<button type="button" class="skb-btn skb-btn--primary" onclick="arm_sendExportWithCourier()">Send with the Courier</button>' +
        '<button type="button" class="skb-btn" onclick="arm_dismissCourierOffer()">Not now</button>' +
        '</div>';
    box.hidden = false;
    if (typeof skui_revealPanel === 'function') skui_revealPanel(box);
}

function arm_sendExportWithCourier() {
    var x = _armLastExport;
    if (!x) return;
    arm_dismissCourierOffer();
    var file = new File([x.text], x.name, { type: 'application/json' });
    _xfrOpenWithFile(file, true);
}

function arm_dismissCourierOffer() {
    var box = document.getElementById('arm-courier-offer');
    if (box) { box.hidden = true; box.innerHTML = ''; }
}

async function _armSaveExportToTransfer(filename, text) {
    // (1) Boot-drive daemon path
    const os = window.SafeKeepOS;
    if (os && typeof os.exportToTransfer === 'function'
        && typeof os.isBootDrive === 'function' && os.isBootDrive()) {
        showStatus('Writing ' + filename + ' to Transfer Drive…', 'info');
        try {
            const res = await os.exportToTransfer(filename, text);
            if (res && res.exported) {
                const sizeNote = res.size ? ' (' + res.size + ' bytes)' : '';
                showStatus('Exported ' + filename + ' to Transfer Drive' + sizeNote + '.', 'success');
                _armOfferCourier(filename, text);
                return true;
            }
            showStatus('Export failed: ' + ((res && res.error) || 'unknown error'), 'error');
            return false;
        } catch (e) {
            showStatus('Export failed: ' + (e && e.message ? e.message : String(e)), 'error');
            return false;
        }
    }

    // (2) Mounted Transfer Drive — modern FSA directory handle path.
    if (window.vaultTransferDriveHandle) {
        try {
            // Task #149: collision-resolve before opening for write.
            // FSA's getFileHandle({ create: true }) followed by
            // createWritable() truncates any pre-existing file at the
            // same path, which is exactly the silent-overwrite path
            // bug-reported in the JSON download flow. Probe with
            // create:false first; if the file already exists, walk a
            // numeric counter (-1, -2, -3, ...) until we find a free
            // slot. The `fileHandle` itself is recreated on every call
            // — never cached, never reused across clicks.
            const writeName = await _armResolveUniqueFilename(
                window.vaultTransferDriveHandle, filename
            );
            const fileHandle = await window.vaultTransferDriveHandle.getFileHandle(writeName, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(text);
            await writable.close();
            const renotice = (writeName !== filename)
                ? ' (renamed from ' + filename + ' — earlier export preserved)'
                : '';
            showStatus('Saved ' + writeName + ' to Transfer Drive' + renotice + '.', 'success');
            _armOfferCourier(writeName, text);
            // The Archive UI mirrors the transfer drive — kick it to
            // pick up the new file without the user having to refresh.
            if (typeof archive_refresh === 'function') {
                try { await archive_refresh(); } catch (_) { /* non-fatal */ }
            }
            return true;
        } catch (e) {
            showStatus('Transfer Drive write failed: ' + (e && e.message ? e.message : String(e)), 'error');
            return false;
        }
    }

    // (3) showSaveFilePicker — no mount, but FSA is available.
    if (typeof window.showSaveFilePicker === 'function') {
        try {
            // Note: `startIn` cannot be a real /media path — Chromium
            // rejects raw filesystem strings — but it accepts a small
            // set of well-known tokens. 'documents' is the safest
            // default: it's almost never the chrome download
            // directory and rarely a sandboxed tmpfs.
            const fileHandle = await window.showSaveFilePicker({
                suggestedName: filename,
                startIn: 'documents',
                types: [{
                    description: 'Wallet export (JSON)',
                    accept: { 'application/json': ['.json'] }
                }]
            });
            const writable = await fileHandle.createWritable();
            await writable.write(text);
            await writable.close();
            showStatus(
                'Saved ' + filename + '. <strong>Transfer Drive not mounted</strong> — ' +
                'mount it from the dashboard for one-click protected exports.',
                'success'
            );
            _armOfferCourier(filename, text);
            return true;
        } catch (e) {
            // AbortError = the user closed the picker. Treat as a
            // benign cancel, not a routing failure.
            if (e && e.name === 'AbortError') {
                showStatus('Save canceled.', 'info');
                return false;
            }
            // Any other error → fall through to the legacy anchor
            // path so the export still succeeds.
        }
    }

    // (4) Legacy <a download> anchor — final fallback.
    try {
        const blob = new Blob([text], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        try { a.click(); }
        finally {
            if (a.parentNode) a.parentNode.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 0);
        }
        showStatus(
            'Download started: ' + filename + '. <strong>Transfer Drive not mounted</strong> — ' +
            'this file went to your browser\'s default download folder. ' +
            'Mount the Transfer Drive for protected exports.',
            'error'
        );
        return true;
    } catch (e) {
        showStatus('Download failed: ' + (e && e.message ? e.message : String(e)), 'error');
        return false;
    }
}

async function arm_downloadColdcardJson() {
    // Soft guard: this downloader is the canonical JSON export path
    // and is also the fallback for text-only formats (slip132,
    // bip380, descriptor_text). The dispatcher arm_downloadActiveExport
    // routes JSON-specific formats (nunchuk_json, electrum_json)
    // elsewhere, so a hit here from one of those values means the
    // dispatcher was bypassed (legacy bridge / saved state) — refuse
    // to write the wrong schema in that case.
    const keyFormatEl = document.getElementById('arm-key-format');
    const kf = keyFormatEl ? keyFormatEl.value : 'coldcard_json';
    if (kf === 'nunchuk_json' || kf === 'electrum_json') {
        showStatus(
            'This export uses the canonical Hardware Wallet JSON schema. ' +
            'Use the dispatcher (Download JSON button) so the right schema is picked.',
            'error'
        );
        return;
    }

    // Re-derive LIVE from current session + inputs. Any failure here
    // means we can't safely export (missing seed, crypto lib not
    // loaded, unsupported config) — surface the message and bail.
    let snapshot;
    try {
        snapshot = await arm_computeColdcardSnapshot();
    } catch (e) {
        showStatus('Export failed: ' + (e && e.message ? e.message : String(e)), 'error');
        return;
    }

    // Task #148: filename suffix is now derived from the LIVE Key
    // Format dropdown (re-read at click time, NOT a hardcoded constant)
    // so each of the four dropdown options that route through this
    // downloader — coldcard_json, descriptor_text, slip132, bip380 —
    // produces a distinct filename instead of all four colliding on
    // 'SLIP-132'. Mapping is centralized in _armKeyFormatToSuffix.
    const liveKeyFormat = (keyFormatEl && keyFormatEl.value) || 'coldcard_json';
    const filename = _armBuildExportFilename(snapshot, liveKeyFormat);

    // Routing: Reliquary Watcher (boot-drive) → mounted FSA handle →
    // showSaveFilePicker → legacy <a download>. See _armSaveExportToTransfer
    // for the full layered policy.
    await _armSaveExportToTransfer(filename, snapshot.jsonText);
}

// ──────────────────────────────────────────────────────────────────────
// Nunchuk-specific minimal JSON wallet-export
// ──────────────────────────────────────────────────────────────────────
//
// Why this exists separately from the canonical Coldcard schema:
// Nunchuk's parser strictly rejects the fully-populated Coldcard
// Generic JSON (chain/account/master xpub plus parallel bipNN blocks).
// User testing confirmed Nunchuk requires a deliberately stripped-down
// shape with exactly two top-level keys — `xfp` and a single dynamic
// `bipNN` block — and exactly four keys inside that block:
//   deriv  — full derivation path with apostrophes
//   xpub   — extended public key, SLIP-132 re-encoded (Zpub for multi-84,
//            Ypub for multi-49, zpub for single-84, ypub for single-49)
//   path   — duplicate of `deriv` (Nunchuk's older builds used `path`,
//            newer ones use `deriv`; emitting both keeps the file
//            forward- and backward-compatible)
//   name   — wallet label, hard-coded to "SafeKeep"
//
// Returns the JS object (NOT serialized) so callers can stringify with
// whatever indentation they prefer. The block-name selection is the
// caller's responsibility via pathType + isMulti.
function _armBuildNunchukJson(seedBytes, HDKey, pathType, isMulti) {
    if (typeof pathType !== 'string' || !pathType) pathType = '84';

    // SLIP-132 version bytes vary by single-vs-multi AND script type.
    // single-sig: zpub (84), ypub (49), xpub (44/86)
    // multi-sig:  Zpub (84), Ypub (49), xpub (44/86)
    var SLIP132_SINGLE = {
        '44': { private: 0x0488ade4, public: 0x0488b21e },
        '49': { private: 0x049d7878, public: 0x049d7cb2 },
        '84': { private: 0x04b2430c, public: 0x04b24746 },
        '86': { private: 0x0488ade4, public: 0x0488b21e }
    };
    var SLIP132_MULTI = {
        '44': { private: 0x0488ade4, public: 0x0488b21e },
        '49': { private: 0x0295b005, public: 0x0295b43f }, // Ypub
        '84': { private: 0x02aa7a99, public: 0x02aa7ed3 }, // Zpub
        '86': { private: 0x0488ade4, public: 0x0488b21e }
    };
    var STANDARD_VB = { private: 0x0488ade4, public: 0x0488b21e };

    var slipMap   = isMulti ? SLIP132_MULTI : SLIP132_SINGLE;
    var versionVB = slipMap[pathType] || slipMap['84'];

    // Block name + path follow the Coldcard generic-export convention.
    // bip48_<N> for multi-sig keyed by script type:
    //   N=0 → Legacy/P2SH (44)
    //   N=1 → Nested SegWit/P2SH-P2WSH (49)
    //   N=2 → Native SegWit/P2WSH (84) AND Taproot (86, falls back to N=2)
    var derivPath, blockName;
    if (isMulti) {
        var bip48Suffix = ({ '44': "0'", '49': "1'", '84': "2'", '86': "2'" })[pathType] || "2'";
        derivPath = "m/48'/0'/0'/" + bip48Suffix;
        blockName = 'bip48_' + ({ '44': '0', '49': '1', '84': '2', '86': '2' })[pathType];
    } else {
        derivPath = "m/" + pathType + "'/0'/0'";
        blockName = 'bip' + pathType;
    }

    // Master fingerprint MUST come from the standard-version-bytes
    // master node, not the SLIP-132 one — the xpub field is allowed to
    // carry the SLIP-132 prefix (Zpub/Ypub/zpub/ypub), but the master
    // fingerprint is wallet-identity and is always plain BIP-32.
    var stdMaster  = HDKey.fromMasterSeed(seedBytes, STANDARD_VB);
    var slipMaster = HDKey.fromMasterSeed(seedBytes, versionVB);
    var slipAccount = slipMaster.derive(derivPath);

    var xfpHex = stdMaster.fingerprint.toString(16).padStart(8, '0').toUpperCase();

    // Strict ordering — Nunchuk's older parsers are positional-token-
    // sensitive. xfp first, then the single bipNN block. Inside the
    // block: deriv → xpub → path → name. No extra keys.
    var out = {};
    out.xfp = xfpHex;
    out[blockName] = {
        deriv: derivPath,
        xpub:  slipAccount.publicExtendedKey,
        path:  derivPath,
        name:  'SafeKeep'
    };
    return out;
}

// Live-state helper: re-derives the Nunchuk JSON profile from the
// CURRENT SeedSession + Armory DOM inputs at call time. Mirror of
// arm_computeColdcardSnapshot — same return contract — so the
// download wrapper can stay symmetrical.
async function arm_computeNunchukSnapshot() {
    const session = window.SeedSession?.get();
    const mnemonic = _armOverrideMnemonic || (session && session.mnemonic);
    if (!mnemonic) throw new Error('No active seed loaded.');

    const { bip39, HDKey } = window.BtcMath || {};
    if (!bip39 || !HDKey) throw new Error('Crypto libraries not available.');

    const passphrase = _armPassphrase();
    const pathType   = document.getElementById('arm-derivation').value;
    const walletType = document.getElementById('arm-wallet-type').value;
    const isMulti    = walletType === 'multi';

    const seedBytes = await bip39.mnemonicToSeed(mnemonic, passphrase);
    const STANDARD_VB = { private: 0x0488ade4, public: 0x0488b21e };
    const masterStd = HDKey.fromMasterSeed(seedBytes, STANDARD_VB);
    const fingerprint = masterStd.fingerprint.toString(16).padStart(8, '0').toLowerCase();

    const jsonObj = _armBuildNunchukJson(seedBytes, HDKey, pathType, isMulti);

    // derivationKey lets the download filename disambiguate single-sig
    // BIP-84 vs multi-sig BIP-48/2', etc. Matches the top-level dynamic
    // key of the JSON itself for consistency.
    const derivationKey = isMulti
        ? ('bip48_' + ({ '44': '0', '49': '1', '84': '2', '86': '2' }[pathType] || '2'))
        : ('bip' + pathType);

    return {
        fingerprint:   fingerprint,
        derivationKey: derivationKey,
        jsonText:      JSON.stringify(jsonObj, null, 2)
    };
}

// Download the currently-active Nunchuk JSON profile.
// Mirrors `arm_downloadColdcardJson` exactly for routing behavior:
// boot-drive → Reliquary Watcher (transfer partition), dev/demo →
// browser Blob anchor. Filename is built by `_armBuildExportFilename`
// from the live `#arm-key-format` dropdown value at click time, in the
// strict form `<FINGERPRINT>-<DERIVATION>-<KEY_FORMAT>.json` — for the
// nunchuk_json option this resolves to suffix `HWW-MINIMAL`
// (e.g. `94EBF9FF-BIP48_2-HWW-MINIMAL.json`). Suffix is brand-agnostic;
// no vendor name appears in the file path. Each dropdown option resolves
// to a distinct suffix so subsequent clicks across different selections
// never collide on disk.
async function arm_downloadNunchukJson() {
    // Strict guard: Nunchuk schema is incompatible with the Coldcard
    // Generic JSON parser (and vice-versa), so a wrong-format invocation
    // here would silently emit a file Nunchuk can't import. Refuse.
    const keyFormatEl = document.getElementById('arm-key-format');
    if (keyFormatEl && keyFormatEl.value !== 'nunchuk_json') {
        showStatus('Switch Key Format to the Hardware Wallet JSON (Minimal) option first.', 'error');
        return;
    }

    let snapshot;
    try {
        snapshot = await arm_computeNunchukSnapshot();
    } catch (e) {
        showStatus('Export failed: ' + (e && e.message ? e.message : String(e)), 'error');
        return;
    }

    // Task #148: filename suffix is now derived from the LIVE Key
    // Format dropdown via the centralized _armKeyFormatToSuffix helper.
    // For nunchuk_json this resolves to 'HWW-MINIMAL', preserving the
    // brand-agnostic, stripped-schema-descriptive convention.
    const filename = _armBuildExportFilename(snapshot, 'nunchuk_json');

    // Same Transfer Drive routing policy as the Coldcard / Electrum
    // downloaders — see _armSaveExportToTransfer.
    await _armSaveExportToTransfer(filename, snapshot.jsonText);
}

// Live-state helper: builds an Electrum Watch-Only Wallet JSON from
// the CURRENT SeedSession + Armory DOM inputs.
//
// SCHEMA: `bip32` keystore (NOT `hardware`). Investigated and confirmed
// against Electrum 4.x source — this file shape lets `File > Open` import
// a watch-only single-sig wallet that preserves the master fingerprint
// in PSBTs WITHOUT triggering Electrum's hardware-plugin loader.
//
// The previous implementation used type="hardware" + hw_type="coldcard"
// + ckcc_xfp (LE uint32) and caused USB plugin instantiation on desktop
// Electrum builds with no Coldcard attached — that whole code path is
// gone.
//
// Critical fields:
//   keystore.type             = "bip32"           (avoid plugin loader)
//   keystore.xprv             = null              (null ⇒ watch-only)
//   keystore.xpub             = SLIP-132 key      (version byte → script type)
//   keystore.derivation       = "m/<NN>'/0'/0'"   (BIP-32 path with apostrophes)
//   keystore.root_fingerprint = 8-hex-LC string   (master XFP, BE hex,
//                                                  no 0x, no uppercase)
//
// At depth ≥ 2 (we export at depth 3) Electrum cannot recover
// root_fingerprint from the xpub alone, so this field is the only
// channel that carries the master XFP into every PSBT Electrum builds.
//
// Returns: { fingerprint: '<8-hex-lowercase>',
//            derivationKey: '<bipNN>',
//            jsonText: '<pretty>' }
// Throws on missing seed / crypto libs / unsupported config / multisig.
async function arm_computeElectrumSnapshot() {
    const session = window.SeedSession?.get();
    const mnemonic = _armOverrideMnemonic || (session && session.mnemonic);
    if (!mnemonic) throw new Error('No active seed loaded.');

    const { bip39, HDKey } = window.BtcMath || {};
    if (!bip39 || !HDKey) throw new Error('Crypto libraries not available.');

    const passphrase = _armPassphrase();
    const pathType   = document.getElementById('arm-derivation').value;
    const walletType = document.getElementById('arm-wallet-type').value;
    const isMulti    = walletType === 'multi';

    // Multi-sig (Specter cosigner export): each cosigner is exported
    // as ITS OWN BIP-32 watch-only JSON, then Specter combines the
    // collected files into the multisig descriptor at import time.
    // The JSON body shape is the same as single-sig (wallet_type:
    // "standard", bip32 keystore, single xpub/derivation/root_fingerprint)
    // — only the derivation path and SLIP-132 version bytes shift to
    // the BIP-48 family. The previous implementation rejected multi-sig
    // outright with a thrown Error; that throw is gone, replaced by the
    // isMulti-aware version-byte and basePath selection below.

    // SLIP-132 version bytes. Single-sig keys are zpub/ypub/xpub;
    // multi-sig (BIP-48) keys are Zpub (P2WSH) / Ypub (P2SH-P2WSH) /
    // xpub. This mirrors the lookup tables already in arm_deriveWallet
    // so the download payload byte-matches the live preview.
    const slip132Single = {
        '84': { private: 0x04b2430c, public: 0x04b24746 },
        '49': { private: 0x049d7878, public: 0x049d7cb2 },
        '44': { private: 0x0488ade4, public: 0x0488b21e },
        '86': { private: 0x0488ade4, public: 0x0488b21e }
    };
    const slip132Multi = {
        '84': { private: 0x02aa7a99, public: 0x02aa7ed3 },  // Zpub (P2WSH)
        '49': { private: 0x0295b005, public: 0x0295b43f },  // Ypub (P2SH-P2WSH)
        '44': { private: 0x0488ade4, public: 0x0488b21e },
        '86': { private: 0x0488ade4, public: 0x0488b21e }
    };
    const versionBytes = (isMulti ? slip132Multi : slip132Single)[pathType];
    if (!versionBytes) throw new Error('Unsupported derivation type: ' + pathType);

    // BIP-48 script-type suffix: 0'=Legacy, 1'=Nested, 2'=Native SegWit
    // (Taproot reuses '2' here purely for table consistency; the
    // upstream validator prevents Taproot × Multi from ever reaching
    // this code path).
    const bip48Suffix = { '44': "0'", '49': "1'", '84': "2'", '86': "2'" };
    const basePath = isMulti
        ? "m/48'/0'/0'/" + bip48Suffix[pathType]
        : 'm/' + pathType + "'/0'/0'";

    const seedBytes = await bip39.mnemonicToSeed(mnemonic, passphrase);
    const hdkey = HDKey.fromMasterSeed(seedBytes, versionBytes);
    const accountNode = hdkey.derive(basePath);

    // The exported fingerprint MUST match the xpub's master key.
    // Both are derived from `mnemonicToSeed(mnemonic, passphrase)`,
    // so we always use the freshly-derived FP — never the stored
    // session.fingerprint, which reflects the base seed only.
    const derivedFP = hdkey.fingerprint.toString(16).padStart(8, '0').toLowerCase();
    const fingerprint = derivedFP;

    // root_fingerprint is the master XFP as 8 lowercase hex chars
    // (big-endian, no 0x prefix). This is what Electrum's bip32
    // keystore reads; the obsolete `ckcc_xfp` LE uint32 is gone with
    // the hardware-plugin path.
    const rootFingerprint = fingerprint.toLowerCase();

    // derivationKey: the abbreviated derivation tag used in the
    // download filename so a single seed can export multiple account
    // structures without overwriting earlier files. For multi-sig
    // exports we tag with bip48_<N> to match the actual path
    // (m/48'/0'/0'/N') and to avoid collisions with single-sig
    // bip84/bip49/bip44 exports of the same seed. Same pattern the
    // Nunchuk snapshot uses — see arm_computeNunchukSnapshot.
    const derivationKey = isMulti
        ? ('bip48_' + ({ '44': '0', '49': '1', '84': '2', '86': '2' }[pathType] || '2'))
        : ('bip' + pathType);

    const jsonObj = {
        seed_version: 53,
        use_encryption: false,
        wallet_type: 'standard',
        keystore: {
            type: 'bip32',
            xpub: accountNode.publicExtendedKey,
            xprv: null,
            derivation: basePath,
            root_fingerprint: rootFingerprint,
            label: 'SafeKeep Watch-Only ' + fingerprint.toUpperCase()
        }
    };

    return {
        fingerprint:   fingerprint,
        derivationKey: derivationKey,
        // jsonText is consumed exclusively by the download writer
        // (`_armSaveExportToTransfer`) — never by the on-screen
        // <textarea>, which builds its own pretty-printed view in
        // `arm_deriveWallet`. Minified output here keeps the file as
        // a single line with no carriage returns, which matches the
        // serialization wallets like Specter / Electrum emit and
        // avoids ambiguity with downstream parsers that key on
        // formatting. The live preview stays pretty-printed for
        // human readability — see the electrum_json branch in
        // `arm_deriveWallet` for the WYSIWYG preview path.
        jsonText:      JSON.stringify(jsonObj)
    };
}

// Download the currently-active Electrum Watch-Only Wallet JSON.
// Mirrors `arm_downloadColdcardJson` exactly for routing behavior:
// boot-drive → Reliquary Watcher (transfer partition), dev/demo →
// browser Blob anchor. Filename is built by `_armBuildExportFilename`
// from the live `#arm-key-format` dropdown value at click time, in the
// strict form `<FINGERPRINT>-<DERIVATION>-<KEY_FORMAT>.json` — for the
// electrum_json option this resolves to suffix `BIP-32-WATCH`
// (e.g. `94EBF9FF-BIP84-BIP-32-WATCH.json`). Lands in the Archive UI
// as an EXPORT entry (`.json` → 'export' classifier). The `-WATCH`
// disambiguator distinguishes this watch-only BIP-32 keystore from the
// canonical SLIP-132/BIP-32 generic exports without naming any wallet
// vendor. Schema body itself is `keystore.type = "bip32"` watch-only
// — no `hw_type`, no `ckcc_xfp`, no USB plugin trigger on file open
// in receiving wallets. Each dropdown option resolves to a distinct
// suffix so subsequent clicks across different selections never
// collide on disk.
async function arm_downloadElectrumWallet() {
    // Strict guard: Electrum's bip32 keystore schema differs sharply
    // from the Coldcard Generic JSON / Nunchuk minimal schema, and
    // the multisig path here would be wrong (Electrum wants the
    // x1/x2/x3 wizard flow per cosigner). Refuse if the dropdown
    // says otherwise.
    const keyFormatEl = document.getElementById('arm-key-format');
    if (keyFormatEl && keyFormatEl.value !== 'electrum_json') {
        showStatus('Switch Key Format to the BIP-32 Watch-Only JSON option first.', 'error');
        return;
    }

    let snapshot;
    try {
        snapshot = await arm_computeElectrumSnapshot();
    } catch (e) {
        showStatus('Export failed: ' + (e && e.message ? e.message : String(e)), 'error');
        return;
    }

    // Task #148: filename suffix is now derived from the LIVE Key
    // Format dropdown via the centralized _armKeyFormatToSuffix helper.
    // For electrum_json this resolves to 'BIP-32-WATCH', distinguishing
    // it from the bip380 dropdown's 'BIP-32' suffix even though both
    // visually mention BIP-32 in their label — the file body shapes
    // are very different (watch-only keystore vs canonical SLIP-132
    // generic JSON), so the filename has to disambiguate.
    const filename = _armBuildExportFilename(snapshot, 'electrum_json');

    // Same Transfer Drive routing policy as the Coldcard / Nunchuk
    // downloaders — see _armSaveExportToTransfer.
    await _armSaveExportToTransfer(filename, snapshot.jsonText);
}

// ──────────────────────────────────────────────────────────────────────
// Electrum Compatible JSON — Coldcard-mimic schema (task #196)
// ──────────────────────────────────────────────────────────────────────
//
// Why this format exists alongside the existing electrum_json watch-only
// keystore: Electrum's PSBT-input → signer mapping was failing
// intermittently when SafeKeepVault PSBT outputs landed back in Electrum
// for cosigning. Root cause: Electrum reads `ckcc_xfp` (a little-endian
// uint32 representation of the master fingerprint bytes) to decide which
// keystore signs which input. The plain `bip32` watch-only keystore
// (electrum_json) carries `root_fingerprint` as big-endian hex — Electrum
// accepts it for read-only address generation but the hardware-keystore
// signing pipeline expects ckcc_xfp specifically.
//
// This export emits a strict Coldcard-shaped keystore with both:
//   • ckcc_xfp  (LE uint32 of the fingerprint bytes)
//   • ckcc_xpub (master root xpub at m/, always BIP-32 standard)
//   • xpub      (derived xpub at active path, SLIP-132 prefix preserved)
//
// Two parallel HDKey instances drive the export — same crypto, different
// version-byte serialization. Avoids the versions-mutation regression
// from task #188 by deriving each form from a fresh root.
async function arm_computeElectrumColdcardSnapshot() {
    const session = window.SeedSession?.get();
    const mnemonic = _armOverrideMnemonic || (session && session.mnemonic);
    if (!mnemonic) throw new Error('No active seed loaded.');

    const { bip39, HDKey } = window.BtcMath || {};
    if (!bip39 || !HDKey) throw new Error('Crypto libraries not available.');

    const passphrase = _armPassphrase();
    const pathType   = document.getElementById('arm-derivation').value;
    const walletType = document.getElementById('arm-wallet-type').value;
    const isMulti    = walletType === 'multi';

    // Multisig refused for the same reason electrum_json refuses it:
    // Electrum multisig wants per-cosigner imports through the wizard.
    if (isMulti) {
        throw new Error('Electrum Compatible JSON is single-sig only — multisig wallets use a per-cosigner import flow. Export Hardware Wallet JSON instead.');
    }

    // SLIP-132 version bytes for the DERIVED xpub at the active path.
    // Electrum's hardware-keystore signing pipeline reads the SLIP-132
    // prefix to infer the script type without parsing the descriptor —
    // so emitting zpub for BIP-84, ypub for BIP-49, xpub for BIP-44/86
    // matches Coldcard's wire format exactly.
    const slip132Single = {
        '84': { private: 0x04b2430c, public: 0x04b24746 }, // zpub
        '49': { private: 0x049d7878, public: 0x049d7cb2 }, // ypub
        '44': { private: 0x0488ade4, public: 0x0488b21e }, // xpub
        '86': { private: 0x0488ade4, public: 0x0488b21e }  // xpub (taproot)
    };
    const slipVersions = slip132Single[pathType];
    if (!slipVersions) throw new Error('Unsupported derivation type: ' + pathType);

    // Standard BIP-32 version bytes — used for the root-level
    // ckcc_xpub. Coldcard always serializes the master root as a
    // standard `xpub` regardless of script type, because the wrapper
    // that wraps it (the keystore "type": "hardware") carries the
    // script-type information separately.
    const bip32Versions = { private: 0x0488ade4, public: 0x0488b21e };

    const basePath  = "m/" + pathType + "'/0'/0'";
    const seedBytes = await bip39.mnemonicToSeed(mnemonic, passphrase);

    // Two parallel HDKey roots from the same seed. Identical crypto
    // (same chain code + same private key); different serialization.
    // Deriving each root fresh avoids the "mutate accountNode.versions
    // and break child derivation" regression of task #188.
    const slipRoot  = HDKey.fromMasterSeed(seedBytes, slipVersions);
    const bip32Root = HDKey.fromMasterSeed(seedBytes, bip32Versions);

    const accountNode = slipRoot.derive(basePath);

    // Master fingerprint = first 4 bytes of Hash160(masterPubkey).
    // hdkey.fingerprint exposes those 4 bytes already packed as a
    // big-endian uint32. The two roots share the same underlying
    // public key so this value is identical for slipRoot vs bip32Root;
    // we read from bip32Root for clarity.
    //
    // The `>>> 0` coercion is defensive against JavaScript's signed-
    // bit-shift quirk: a fingerprint with the high bit set comes back
    // as a negative int32, and unsigned-rightshift converts it to the
    // correct uint32 value before any further bit work.
    const fpBigEndian = bip32Root.fingerprint >>> 0;
    const fpHexBE     = fpBigEndian.toString(16).padStart(8, '0').toLowerCase();

    // ── ckcc_xfp: little-endian uint32 of the same 4 fingerprint bytes ──
    //
    // This is the core of the bug fix. Coldcard's PSBT-input signer-
    // mapping reads ckcc_xfp as a little-endian uint32. Reading it as
    // big-endian (or as the opaque hex-string root_fingerprint) makes
    // Electrum fail to associate the input with the SafeKeepVault
    // hardware keystore and return "no matching keystore" intermittently.
    //
    // Conversion uses DataView for byte-perfect portability — the same
    // 4 bytes are written big-endian, then re-read little-endian.
    // Equivalent to byte-reversing the big-endian hex (e.g. "8a41c8e1"
    // → "e1c8418a") and re-parsing, but immune to JS bit-shift sign
    // surprises and visibly correct under code review.
    const _xfpBuf  = new ArrayBuffer(4);
    const _xfpView = new DataView(_xfpBuf);
    _xfpView.setUint32(0, fpBigEndian, /*littleEndian=*/false); // BE write
    const ckcc_xfp = _xfpView.getUint32(0, /*littleEndian=*/true); // LE read

    // Coldcard / Electrum's `derivation` field uses 'h' for hardened
    // indices (e.g. "m/84h/0h/0h"); apostrophes work too but 'h' is
    // the canonical form Coldcard exports and Electrum imports.
    const derivationH = basePath.replace(/'/g, 'h');

    const derivationKey = 'bip' + pathType;

    const jsonObj = {
        seed_version: 17,
        use_encryption: false,
        wallet_type: 'standard',
        keystore: {
            type:       'hardware',
            hw_type:    'coldcard',
            label:      'SafeKeepVault Import ' + fpHexBE.toUpperCase(),
            ckcc_xfp:   ckcc_xfp,
            ckcc_xpub:  bip32Root.publicExtendedKey,    // standard xpub at m/
            derivation: derivationH,
            xpub:       accountNode.publicExtendedKey   // SLIP-132 at active path
        }
    };

    return {
        fingerprint:   fpHexBE,
        derivationKey: derivationKey,
        // jsonText is consumed exclusively by the download writer
        // (`_armSaveExportToTransfer`) — never by the on-screen
        // <textarea>, which builds its own pretty-printed view in
        // `arm_deriveWallet`. Minified output here matches the
        // single-line serialization wallets like Electrum/Coldcard
        // emit. The live preview stays pretty-printed for human
        // readability — see the electrum_coldcard_json branch in
        // `arm_deriveWallet` for the WYSIWYG preview path.
        jsonText:      JSON.stringify(jsonObj)
    };
}

async function arm_downloadElectrumColdcardJson() {
    const keyFormatEl = document.getElementById('arm-key-format');
    if (keyFormatEl && keyFormatEl.value !== 'electrum_coldcard_json') {
        showStatus('Switch Key Format to the Electrum Compatible JSON option first.', 'error');
        return;
    }

    let snapshot;
    try {
        snapshot = await arm_computeElectrumColdcardSnapshot();
    } catch (e) {
        showStatus('Export failed: ' + (e && e.message ? e.message : String(e)), 'error');
        return;
    }

    // Filename suffix resolves to 'ELECTRUM-CC' via _armKeyFormatToSuffix —
    // distinguishes this Coldcard-mimic export from the existing
    // 'BIP-32-WATCH' (electrum_json) sibling so a single seed can emit
    // both without one overwriting the other on the Transfer Drive.
    const filename = _armBuildExportFilename(snapshot, 'electrum_coldcard_json');
    await _armSaveExportToTransfer(filename, snapshot.jsonText);
}

// Toggle the QR display below the action button row.
//
// The QR encodes WHATEVER is currently shown in the #arm-xpub <pre>
// block — so this works uniformly across every Key Format:
//   • slip132 / bip380           → plain xpub string
//   • descriptor_text (BIP-380)  → "[fp/deriv-h]xpub" bracket descriptor
//   • coldcard_json / nunchuk_json / electrum_json → full JSON payload
//
// Large JSON payloads (Coldcard's canonical schema with all bipNN blocks
// can exceed ~1KB; even the trimmed single-bipNN form is ~400-500 bytes)
// can exceed QR v40-H capacity. The QRCode library throws in that case;
// we now surface a clear error instead of swallowing it silently.
async function arm_toggleXpubQR() {
    const container = document.getElementById('arm-xpub-qr');
    const qrBtn     = document.getElementById('arm-xpub-qr-btn');
    if (!container) return;

    // Task #137: derive the next state from the DOM, not from a cached
    // flag. External actions (arm_init re-entry, format-change handler,
    // future code paths) can hide the container without notifying us;
    // a blind `_armXpubQRVisible = !_armXpubQRVisible` would then take
    // the wrong branch on the next click, so the label and the actual
    // visibility would drift apart. Inline `style.display` is reliable
    // here because every mutation site writes either 'block' or 'none'
    // directly; the markup default is also inline `display: none`. We
    // still keep `_armXpubQRVisible` in sync so the format-change
    // handler's `if (_armXpubQRVisible) { re-render canvas }` branch at
    // line ~27919 keeps working.
    const isCurrentlyVisible = container.style.display !== 'none'
                            && container.style.display !== '';
    const willBeVisible = !isCurrentlyVisible;
    _armXpubQRVisible = willBeVisible;

    if (willBeVisible) {
        container.style.display = 'block';
        if (qrBtn) qrBtn.textContent = 'Hide QR';
        const payload = document.getElementById('arm-xpub').textContent;
        if (payload && !payload.startsWith('Calculating') && !payload.startsWith('Confirm the passphrase') && window.QRCode) {
            const canvas = document.getElementById('arm-xpub-qr-canvas');
            try {
                // Same 580px bitmap as before. A dense payload (the JSON
                // formats) gets the option to play as an animated BC-UR QR
                // code; one too big for any single QR plays animated.
                // The JSON key formats always offer the animated version:
                // Nunchuk only reads a scanned key as BC-UR, however small.
                var kf = document.getElementById('arm-key-format').value;
                var isJson = /_json$/.test(kf);
                var forNunchuk = kf === 'coldcard_json' || kf === 'nunchuk_json';
                await skqr_render(canvas, payload, {
                    width: 580, margin: 2,
                    color: { dark: '#000000', light: '#ffffff' }
                }, {
                    offer: isJson,
                    note: forNunchuk ? 'Nunchuk: add the key as a Passport and scan the animated QR code. ' +
                        'Sparrow and other wallets that scan BC-UR read it too.' : ''
                });
            } catch (e) {
                // Most common failure: payload exceeds v40-H capacity.
                // Hide the empty canvas + reset the button so the UI
                // returns to a known-good state, then explain.
                container.style.display = 'none';
                if (qrBtn) qrBtn.textContent = 'Show QR';
                _armXpubQRVisible = false;
                showStatus(
                    'QR encoding failed — the JSON payload is too large for a static QR. ' +
                    'Use the Download JSON button to write the file to the Transfer Drive instead.',
                    'error'
                );
            }
        }
    } else {
        container.style.display = 'none';
        if (qrBtn) qrBtn.textContent = 'Show QR';
        skqr_stop(document.getElementById('arm-xpub-qr-canvas'));
    }
}

// Minimal HTML escape for text pulled from the live DOM before re-injection.
function _armEsc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Populate the cold-storage print document (#arm-print-doc) from the LIVE tool
// state. Reads only rendered values, so it always reflects exactly what the
// Armory computed (incl. passphrase-derived xpub / manual seeds). Re-renders
// the zpub QR onto a dedicated print canvas so the on-screen QR widget is
// untouched. Returns a Promise (QR render is async).
async function _armBuildPrintDoc(fp) {
    var $ = function (id) { return document.getElementById(id); };

    // Fingerprint
    if ($('arm-pd-fp')) $('arm-pd-fp').textContent = fp || '--------';

    // Checksum-only: print ONLY the final seed word (verifies the handwritten
    // backup). The full phrase is never rendered. Read the last word from the
    // live grid; fall back to the dedicated checksum element if present.
    var cells = document.querySelectorAll('#arm-seed-grid .bip85-out-word');
    var finalWord = '';
    if (cells.length) {
        finalWord = cells[cells.length - 1].textContent.trim();
    } else {
        var ckEl = $('arm-checksum-word');
        if (ckEl) finalWord = ckEl.textContent.trim();
    }
    if ($('arm-pd-seed')) {
        $('arm-pd-seed').innerHTML = finalWord
            ? '<span class="arm-pd-word-num">' + cells.length + '</span><span class="arm-pd-checksum-word">' + _armEsc(finalWord) + '</span>'
            : '<em>No seed loaded.</em>';
    }

    // Passphrase — explicit checkbox state (filled vs empty), value only if used.
    var ppEl = $('arm-passphrase');
    var pp = (ppEl && ppEl.value) ? ppEl.value : '';
    var used = pp.length > 0;
    if ($('arm-pd-pp-state')) {
        $('arm-pd-pp-state').innerHTML =
            '<span class="arm-pd-check">' + (used ? '&#9744;' : '&#9745;') + ' No Passphrase Used</span>' +
            '<span class="arm-pd-check">' + (used ? '&#9745;' : '&#9744;') + ' Passphrase Required</span>';
    }
    var ppVal = $('arm-pd-pp-val');
    if (ppVal) {
        ppVal.style.display = used ? 'block' : 'none';
        ppVal.textContent = used ? pp : '';
    }

    // Derivation path + extended public key (continuous strings; CSS word-break
    // wraps them inside the box).
    if ($('arm-pd-path')) $('arm-pd-path').textContent = (($('arm-path') || {}).textContent || '').trim();
    var xpub = (($('arm-xpub') || {}).textContent || '').trim();
    if ($('arm-pd-xpub')) $('arm-pd-xpub').textContent = xpub;

    // Receive addresses (continuous) from the live table.
    var rows = document.querySelectorAll('#arm-addr-body tr');
    var addrHtml = '';
    for (var r = 0; r < rows.length; r++) {
        var tds = rows[r].querySelectorAll('td');
        if (tds.length < 2) continue;
        addrHtml += '<div class="arm-pd-addr-row">' +
                    '<span class="arm-pd-addr-idx">' + _armEsc(tds[0].textContent.trim()) + '</span>' +
                    '<span class="arm-pd-addr-val">' + _armEsc(tds[1].textContent.trim()) + '</span>' +
                    '</div>';
    }
    if ($('arm-pd-addrs')) $('arm-pd-addrs').innerHTML = addrHtml || '<em>No addresses.</em>';

    // Generation date for the footer.
    if ($('arm-pd-date')) $('arm-pd-date').textContent = new Date().toLocaleString();

    // QR — re-render the xpub onto the print canvas (skip if payload invalid
    // or the QR library / canvas is unavailable).
    var frame = $('arm-pd-qr-frame');
    var canvas = $('arm-pd-qr-canvas');
    var canQR = xpub && xpub.indexOf('Calculating') !== 0 && window.QRCode &&
                typeof window.QRCode.toCanvas === 'function' && canvas;
    if (frame) frame.style.display = canQR ? 'block' : 'none';
    if (canQR) {
        try {
            await window.QRCode.toCanvas(canvas, xpub, {
                width: 320, margin: 2, color: { dark: '#000000', light: '#ffffff' },
                errorCorrectionLevel: 'M'
            });
        } catch (e) {
            if (frame) frame.style.display = 'none';
        }
    }
}

async function arm_print() {
    if (!_descPassphraseConfirmed('arm-passphrase')) {
        showStatus('Type the passphrase a second time to confirm it before printing.', 'error');
        return;
    }
    // Set document title for the print filename. Use the passphrase-derived
    // fingerprint when a passphrase is active so the sheet matches the exports.
    const origTitle = document.title;
    var ppFpEl = document.getElementById('arm-pp-fp');
    var ppActive = ppFpEl && ppFpEl.parentElement && ppFpEl.parentElement.style.display !== 'none'
                   && ppFpEl.textContent && ppFpEl.textContent !== '--------';
    const fp = ppActive
        ? ppFpEl.textContent
        : (document.getElementById('arm-fingerprint').textContent || '');
    document.title = fp + ' - SafeKeep Cold Storage Backup';

    // Build the structured cold-storage document (and render its QR) BEFORE
    // adding the print class, so the compositor snapshots a fully-populated doc.
    try {
        await _armBuildPrintDoc(fp);
    } catch (err) {
        showStatus('Could not build the backup document: ' + (err && err.message ? err.message : err), 'error');
        document.title = origTitle;
        return;
    }

    document.body.classList.add('printing-armory');

    function _doPrint() {
        window.print();
        setTimeout(function() {
            document.body.classList.remove('printing-armory');
            document.title = origTitle;
        }, 500);
    }

    // Skip the Transfer Drive reminder if the drive is already mounted
    if (window.vaultTransferDriveHandle) {
        _doPrint();
    } else {
        _skbPrintInterstitial(_doPrint);
    }
}


