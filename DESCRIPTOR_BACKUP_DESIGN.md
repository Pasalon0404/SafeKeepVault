# Design note: encrypted backups of a wallet's descriptor (BIP-138)

Status: **built** (Dec 11, 2026), on the branch; not yet tried on hardware.
The owner took every proposal under "Decisions". Follows the review of
EntropyLab (idea 3), which already ships it.

Built as designed, except:
- **no flash drive yet** (save or open): the flash drive helper writes
  only `NAME-signed.psbt` and lists only transaction files. The Transfer
  Drive, the QR code and print cover it for now; adding `.bip138` to the
  helper is a small follow-up;
- each key's path is taken from the descriptor's origins, and stored only
  when it isn't on the BIP's common list;
- code: `shared/bip138.js` (window.BIP138; `@noble/ciphers` 2.4.0, pinned),
  `dbk_*` in `app/src/js/descriptor/encrypted-backup.js` (Output Descriptor → Saved Wallets), two
  start-up self-checks; tests `test-bip138-vectors.mjs` (129, every
  official vector, copied in `test-fixtures/bip138/`) and
  `test-descriptor-backup.mjs` (22, built app).

## The idea

A multisig wallet can't be spent, or even found, from its seeds alone. You
also need its **descriptor**: the recipe that lists every cosigner's xpub
and how they combine (for example "2 of these 3 keys"). If one seed is lost
in a 2-of-3, the other two can still spend, but only if someone still has
the lost key's xpub, which lives in the descriptor.

So the descriptor should be kept in many places. But a plain copy shows
whoever finds it every address and balance of the wallet, forever. People
end up keeping too few copies.

**BIP-138** ("Compact Encryption Scheme for Non-seed Wallet Data", draft
v0.1.3, Sep 2026) encrypts a descriptor so that **only someone holding one
of the wallet's own xpubs** can open it. The file can then sit in email,
cloud storage, a spare flash drive or a printed QR code without telling a
stranger anything. Each cosigner can open it with their own seed.

It's a backup of the descriptor, **not of any seed**: it holds no private
key, can't spend anything, and doesn't help if the seeds are lost.

## How BIP-138 works (summary of the draft)

- **Who can open it:** for each eligible key in the descriptor, take the
  x-only public key of its root xpub (`p1 … pn`, sorted). Then
  - `s = tagged_hash("BIP138_DECRYPTION_SECRET", p1 | … | pn)` is the
    encryption key;
  - each key holder gets `c_i = s ⊕ tagged_hash("BIP138_INDIVIDUAL_SECRET", p_i)`,
    stored in the file. Knowing `p_i` gives back `s`; nothing else does.
- **Eligible keys:** only xpubs followed by a derivation step or wildcard
  (`xpub/<0;1>/*`, the normal form in SafeKeep's saved wallets). Literal
  public keys, bare xpubs and the Taproot "nothing up my sleeve" key are
  left out, because they appear on chain when coins are spent and would let
  anyone open the backup. The user must be told about any key left out.
- **Encryption:** ChaCha20-Poly1305 (RFC 8439), a random 96-bit nonce
  (never all zero), no associated data.
- **File:** `BIP138` magic, version `0x01`, optional derivation paths,
  the individual secrets (padded with random decoys to 5, 10, 20 …, so
  the file doesn't show how many cosigners there are), the cipher id,
  nonce, length and ciphertext. Inside: one or more content items, here
  a BIP-380 descriptor (`0x01 017c`). Raw file `.bip138`; Base64 text
  for QR codes and `.txt`.
- **Opening:** the holder derives their account xpub (the BIP lists the
  common paths to try: `m/48h/0h/{0..9}h/2h`, `m/84h/0h/{0..9}h`, and so
  on, plus any paths stored in the file), and tries it against every
  individual secret until one decrypts.

Size: a 2-of-3 with origins is about 450 characters; its backup is about
650 bytes, about 880 Base64 characters, so one QR code.

## How it works for the user

**Making a backup** (Output Descriptor tool → Saved wallets → a wallet →
**Encrypted backup**):

1. SafeKeep shows who can open it: "Any of these keys can open this
   backup: 73C5DA0A, 5436D724, 12A5E9C3" (fingerprints from the
   descriptor's origins). Any key left out is named, with why.
2. A plain warning, once: "If one of these xpubs was ever shared with a
   wallet company's server (Ledger Live and Trezor Suite send account
   xpubs to theirs), that company could open this backup too."
3. Choose where it goes:
   - **QR code** (Base64), to photograph or scan into a phone;
   - **Save to the flash drive** or **Transfer Drive** as `NAME.bip138`;
   - **Print** it (decision 3).
4. A reminder under it: "Not a seed backup. Keep your seeds as they are.
   Keep a plain copy of the descriptor somewhere you trust as well: this
   format is still a draft."

**Opening one** (Output Descriptor tool → **Open an encrypted backup**):

1. Scan its QR code, or pick the `.bip138` / `.txt` file from the flash
   drive or Transfer Drive.
2. SafeKeep tries the seed in use (and the Seed Vault's seeds, decision 4)
   at the paths the BIP lists and any stored in the file. Only public keys
   are derived; nothing is signed.
3. If one opens it: the descriptor is shown with its checksum checked,
   with **Save as a wallet** (into Saved wallets, under the name stored
   in the backup if there is one). If none does: "None of the seeds here
   is one of this wallet's keys", and which seeds and paths were tried.

## How it's built

- **New library: `@noble/ciphers`** (ChaCha20-Poly1305), from the author of
  `@noble/curves` and `@noble/hashes` that SafeKeep already uses, pinned to
  an exact version in `package-lock.json` and bundled like the others.
  `shared/self-test.js` gains an RFC 8439 vector and one BIP-138 vector,
  so a broken copy stops the app at start-up like the other self-checks.
- **`shared/bip138.js`** (pure functions, no screen):
  `encodeBackup(descriptor, { name })` → bytes, `decodeBackup(bytes, xonlyKeys)` →
  `{ descriptor, name }`, `recipientKeys(descriptor)` → `{ keys, excluded }`.
  Descriptor parsing reuses the Output Descriptor tool's key-expression
  parser; tagged hashes reuse `schnorr.utils.taggedHash`.
- **Screens:** in the Output Descriptor tool's saved-wallet card and a new
  "Open an encrypted backup" entry; QR codes through the existing painter
  and scanner; files through the existing flash drive and Transfer Drive
  calls (`saveToFlashDrive` takes a name and bytes; it needs `.bip138`
  accepted next to `.psbt`, a one-line change in
  `safekeep-flash-drive.py` and its tests).
- **What goes in:** one descriptor per backup, with its checksum, as a
  BIP-380 item; the wallet's name as a separate string item (`0x03`),
  which other wallets skip. Derivation paths are stored only if one isn't
  on the BIP's common list (fewer hints for a stranger). Decoys padded to
  the BIP's buckets.
- No change to the vault, the OS watchers or Encrypted Backup.

## Compatibility today

- **Liana** uses an earlier version of the scheme (magic `BEB`), which the
  BIP says is not compatible; moving it to BIP-138 is only planned (an
  open issue).
- **Bitcoin Core:** a proof of concept (Sjors/bitcoin #109), not merged.
- **EntropyLab:** writes and opens BIP-138 for multisig.
- **Sparrow, Specter, Nunchuk, Electrum:** no support found. Until they add
  it, a SafeKeep backup is opened by SafeKeep (any flash drive holding one
  of the wallet's seeds) or EntropyLab.

## Decisions for the owner

1. **Which wallets:** multisig only, or single-sig too? A single-sig
   descriptor can be rebuilt from its seed, so a backup adds little.
   Proposed: multisig (and any wallet with more than one key) only.
2. **One wallet per backup, or all saved wallets in one?** The BIP allows
   several descriptors in one file. Proposed: one per wallet, simpler to
   explain and to give each cosigner only their wallet; "all at once"
   later if wanted.
3. **Print it:** add a printed page (QR code, the wallet's name, the
   fingerprints that can open it, and "not a seed backup")? Proposed: yes,
   through the existing print path. Paper in a second location survives
   what a flash drive doesn't.
4. **Which seeds can open one:** the seed in use only, or also the Seed
   Vault's seeds and a typed or scanned xpub (from a hardware wallet)?
   Proposed: the seed in use and the Seed Vault; an xpub later.
5. **The draft status:** label it "BIP-138 (draft)" in the app, and keep
   the plain descriptor export next to it? Proposed: yes to both, until
   the BIP is final.

## Tests

- `app/test-bip138-vectors.mjs` (Node): every official test vector in
  `bip-0138/test_vectors/` (recipient keys, content types, payload,
  derivation paths, individual secrets, encryption secret,
  ChaCha20-Poly1305, complete backups, BIP-380 documents), including the
  all-zero nonce that must be refused.
- `app/test-descriptor-backup.mjs` (built app), a 2-of-3 {A, B, C}:
  - A, B and C each open the backup; D can't, and is told so;
  - the descriptor comes back byte for byte, with its name, and saves as a
    wallet;
  - a descriptor with a literal key or a bare xpub: that key is left out
    and named; with no eligible key at all, no backup is made;
  - the file never contains a fingerprint, xpub or address in the clear;
    the decoys bring the count of secrets to 5;
  - QR code and file round trips; a damaged or truncated file is refused
    with a plain message.
- `usbbootdrive/tests/test-flash-drive.py`: `.bip138` saved and listed.
