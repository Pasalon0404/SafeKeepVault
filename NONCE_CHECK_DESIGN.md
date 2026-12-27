# Design note: checking signatures and their nonces in the PSBT Signer

Status: **built** (Dec 11, 2026), on the branch; not yet tried on hardware.
The owner took every proposal under "Decisions" (decision 5, checking a
raw transaction without signing, is left for later). Prompted by the
Ledger Taproot flaw (Galaxy Research, Dec 11) and EntropyLab's "Nonce
Inspector".

Built as designed, except:
- the history lives in `settings/signature-history.json`, so Encrypted
  Backup's **Application Settings** carries it, rather than as its own
  backup item. It isn't counted as a "change since your last backup"
  (`safekeep-backup-state.py` skips it), since it changes with every
  transaction loaded;
- tags are 16 bytes (32 hex characters) of a BIP-340-style tagged hash
  (`SafeKeep/sig-key`, `SafeKeep/sig-nonce`, `SafeKeep/sig-msg`); at most
  5000 entries, the oldest dropped first;
- code: `_psbtCheckSignatures`, `_psbtShowSigCheck` in `app/src/js/psbt/signature-check.js`;
  `loadSignatureHistory` / `saveSignatureHistory` in `app/shared/boot.js`;
  the Signature History Watcher in `safekeep-boot.sh` (validates the file,
  normal boots only); test `app/test-psbt-nonce-check.mjs` (21 checks).

## The idea

Every Bitcoin signature uses a secret one-time number, the nonce. Its
public half, `r` (ECDSA) or `R` (Schnorr/Taproot), is visible in the
signature itself. If one key ever signs two different messages with the
same nonce, anyone who sees both signatures can compute that key's private
key with a few lines of arithmetic. That's the end of every coin the key
controls.

SafeKeep's own signatures can't do this: they use RFC 6979 (ECDSA) and
BIP-340 (Schnorr) nonces, which are computed from the key and the message,
so the random number generator can't make them repeat (checked Dec 11
with the generator forced to all zeros: 200 messages, 200 different
nonces). But a multisig transaction also carries **other devices'
signatures**: a Coldcard, a Trezor, a cosigner's Ledger, a phone wallet.
Today the Signer counts those signatures and passes them on. It doesn't
check that they're valid, or that their nonces are safe.

This adds a check, run on every signature in the transaction, whoever made
it:

1. **Is each signature valid** for this transaction? An invalid signature
   makes the transaction fail to broadcast, and from a hardware wallet it
   can be a sign of a fault or a tampered device.
2. **Did one key use the same nonce twice?** If so, broadcasting the
   transaction publishes that key's private key.
3. Optionally, **across transactions**: has this key used this nonce before,
   in an earlier transaction SafeKeep saw?

When everything is fine, the user sees nothing but one quiet line under
Details. When something is wrong, a warning opens by itself, following the
Signer's rule: anything that needs attention stays open.

## What it catches, and what it can't

| Problem | Caught? |
|---|---|
| A signature that doesn't match the transaction (wrong key, corrupted, tampered) | Yes, always |
| The same key and the same nonce on two inputs of this transaction (for example many inputs from one reused address) | Yes, always |
| The same key and nonce in an earlier transaction SafeKeep saw | Yes, with the history (decision 2) |
| Nonces that are all different but **biased** (slightly predictable). This was the Ledger flaw: it took about 50 signatures and lattice mathematics to exploit | **No.** Spotting a bias needs hundreds of signatures and an attack, not a check. SafeKeep can only reduce the exposure (decision 4) |
| A device that leaks its key through the nonce on purpose ("nonce covert channel", the threat anti-exfil protocols address) | **No**, the nonces look random |

The note on screen must not overclaim: "No reused nonces found" means
exactly that, not "this device is safe".

## How it works for the user

The check runs:
- when a transaction is loaded (any way in: QR code, flash drive, Transfer
  Drive, Courier), on the signatures already in it;
- again after every signature is added on the signed screen: SafeKeep's
  own, a Seed Vault seed, a Coldcard, a Trezor, another seed.

**All fine:** under Review → Details, one line: "Signatures checked: 3 of 3
valid, no reused nonces." Nothing else changes.

**A reused nonce:** a red warning at the top of the Review or Send back
step, open:

> **Don't send this transaction.** Key `73C5DA0A` (Coldcard) signed two
> parts of it with the same secret number. Anyone who sees both signatures
> can work out that key's private key. Nothing has been broadcast yet, so
> nothing is lost. Move this wallet's coins to a new wallet, without this
> device, before using it again.

The QR code and the file buttons are held back behind "Show it anyway" in
Advanced (decision 3), because sending the transaction is what exposes the
key.

**An invalid signature:** an amber warning naming the key and the input:
"This signature doesn't match the transaction. The wallet would reject it.
Sign that part again, and if it happens again with the same device, stop
using it until you know why." The transaction isn't finalized with it.

## How it's built

- **`_psbtCheckSignatures(bytes)`** in `app/src/js/psbt/signature-check.js`, returning
  `{ checked, valid, invalid: [...], reused: [...] }` and making no changes.
  For each input:
  - collect every signature: `partialSig` (ECDSA), `tapKeySig` and
    `tapScriptSig` (Schnorr), and the signatures inside an already
    finalized input (`finalScriptWitness` / `finalScriptSig`: P2WPKH
    `[sig, pubkey]`, P2WSH multisig `[<>, sig…, script]`, P2TR key path
    `[sig]`);
  - compute that input's message (the sighash) for each signature's
    sighash type with btc-signer's own preimage functions:
    `preimageLegacy`, `preimageWitnessV0`, `preimageWitnessV1` (to confirm
    in btc-signer 2.0.1; they need each input's previous output, which the
    Review step already requires);
  - verify: `secp256k1.verify` (DER, without insisting on low-S, which is a
    relay rule, not a validity rule), or `schnorr.verify` against the
    input's output key or tap-leaf key.
- **Reuse:** group signatures by public key; within a key, two signatures
  with the same `r` / `R` and **different** sighashes is a reuse. The same
  `r` on the same sighash is not: SafeKeep and every RFC 6979 device make
  the identical signature when asked to sign the same thing twice.
- **History (decision 2):** for each checked signature, record
  `{ key: SHA-256("SafeKeep nonce key" ‖ pubkey), r: SHA-256("SafeKeep nonce r" ‖ r), m: SHA-256("SafeKeep nonce msg" ‖ sighash), date }`
  in the vault as `nonce-history.json`, read and written through the
  existing vault file calls. Only hashes, so the file names no address,
  amount or transaction. About 150 bytes per signature, so 10,000
  signatures is 1.5 MB. In a Temporary Session: memory only.
- **Results on screen:** the Details line and the warnings described above,
  using the Review step's existing alert styles.
- No change to the OS or the root helpers.

## Decisions for the owner

1. **Check signatures from other devices at all?** Proposed: yes, always,
   with no setting. It costs a fraction of a second per transaction.
2. **History across transactions:** keep the hashed history in the vault,
   or check each transaction on its own? Proposed: keep it. Most nonce
   reuse in the wild has been across transactions, and the vault is
   already where SafeKeep keeps things. Include it in Encrypted Backup as
   its own unchecked item ("Signature history").
3. **A reused nonce: block or warn?** Proposed: hold back the QR code and
   files behind "Show it anyway" in Advanced, as Force Sign is. Not a hard
   block: a user may need the transaction for a record or a report.
4. **Address reuse, the Ledger flaw's trigger:** when the history shows one
   key has signed 20 or more times, show a quiet note: "This address has
   signed 20 transactions. Using a new address each time limits what any
   flaw in a signing device can expose." Proposed: yes, only from the
   history, only as a note.
5. **Check a transaction without signing:** let the Signer take a fully
   signed raw transaction (hex, as Sparrow exports it) just to run this
   check, for example on old transactions from a Ledger? Proposed: yes,
   later; it needs the previous outputs for Taproot inputs, which a raw
   transaction doesn't carry.

## Tests

- `app/test-psbt-nonce-check.mjs` (built app), with transactions made in
  the test:
  - all valid, no reuse: the quiet Details line, no warning;
  - two inputs from one key signed **by hand with the same nonce** (the
    test computes `r`/`s` directly from a fixed `k`), once for ECDSA
    (P2WPKH and P2WSH multisig) and once for Schnorr (P2TR): the red
    warning names the key, the QR code is held back, and the private key
    the test recovers from the two signatures equals the real one (so
    the test proves the danger is real);
  - the same signature twice on the same message: no warning;
  - a signature with one byte changed: the amber warning, not finalized;
  - an already finalized input carrying a reused nonce: caught;
  - history: a reuse split across two transactions is caught the second
    time; a Temporary Session keeps nothing;
  - nothing from the history appears in the clear in the vault file.
- `test-os-lockdown.mjs`: no change expected.
