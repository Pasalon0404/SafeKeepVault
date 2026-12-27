// ============================================================
// PSBT SIGNER — SPA State
// ============================================================

// ---- PSBT Signer State ----
let _psbtLoadedBytes = null;     // Raw PSBT Uint8Array (post-downgrade for v2 SP)
let _psbtLoadedFilename = '';    // Original filename
let _psbtSignedBytes = null;     // Signed PSBT bytes
let _psbtOriginalV2Bytes = null; // Original PSBT v2 envelope (BIP-375 SP), saved
                                 // before downgrade so signatures can be merged
                                 // back into it for export (Sparrow needs v2).
let _psbtSpInputProofs = null;   // In-memory BIP-375 per-input proofs (0x1d ECDH
                                 // share + 0x1e DLEQ) computed during the v2→v0
                                 // downgrade. Stashed here as ready-to-splice kv
                                 // records so the v2 merge injects them directly,
                                 // independent of whether the bytes survive a
                                 // btc-signer round-trip. Array<inputIdx ->
                                 // [{type, keyData, kvBytes}]>. Reset every ingest.
let _psbtSpGlobalProofs = null;  // BIP-375 GLOBAL ECDH share (0x07) + DLEQ (0x08),
                                 // computed from the SUMMED input key when this
                                 // signer holds every eligible input (single-signer
                                 // => spec SHOULD use the global share). Array of
                                 // {type, keyData, kvBytes} injected into the v2
                                 // GLOBAL map by the merge. Reset every ingest.
let _psbtRawTxHex = null;       // Finalized raw tx hex (null if not fully signed)
let _psbtKeySource = 'vault';    // 'vault', 'temp', or 'seedvault' (only while psbtCosignSeedVault signs)
let _psbtTempSeed = null;        // Temporary mnemonic string (will be wiped)
let _psbtCameraScanner = null;   // SKScanner instance (jsQR)
let _psbtUrDecoder = null;       // UR decoder for animated QR
let _psbtQrAnimTimer = null;     // Animation timer for multi-frame QR export
let _psbtQrFormat = 'standard';     // 'nunchuk-hex' | 'electrum-hex' | 'standard' — Task #141: default to Standard (Base64) to align with the dominant ecosystem format (Sparrow / BlueWallet single-sig / Electrum). User can switch to Nunchuk/Electrum hex variants via the dropdown.
let _psbtScanProcessing = false; // Guard against duplicate scan callbacks
let _psbtCameraTarget = 'psbt';  // 'psbt' = Phase 1 PSBT ingest, 'seed' = Phase 2 Seed QR scan
let _psbtBbqrParts = {};          // BBQr accumulated frame data by part number
let _psbtBbqrTotal = 0;           // BBQr expected total parts
let _psbtBbqrEncoding = '';       // BBQr encoding type (H, 2, Z)
let _psbtCourier = null;          // Courier file collector (animated file frames), in memory only

// Blue Wallet (and other watch-only wallets without xpub fingerprint data)
// hardcode the master fingerprint as 00000000. Treat as a wildcard match.
const PSBT_WILDCARD_FP = '00000000';

const PSBT_NETWORK = {
    bech32: 'bc',
    pubKeyHash: 0x00,
    scriptHash: 0x05,
    bip32: { public: 0x0488b21e, private: 0x0488ade4 }
};

