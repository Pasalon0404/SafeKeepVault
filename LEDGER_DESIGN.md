# Design note: a Ledger as a multisig co-signer over USB

Status: proposal for the owner's review (Dec 20, 2026). Nothing is built yet.

## The idea

A Ledger joins the Coldcard and the Trezor as a USB signer in the PSBT
Signer. Its role is the Coldcard's: a **co-signer**, one key of a multisig
wallet, kept on its own device. It is never the vault seed's key (that is
the Trezor's role) and never two signatures from the same key.

The user plugs the Ledger into the SafeKeep computer, opens its Bitcoin app,
and SafeKeep sends it the half-signed transaction. The Ledger shows the
amounts, the destinations and the fee on its own screen; the user approves
there, and SafeKeep gets the transaction back with one more signature.

Owner's test device: an original Ledger Nano S. The design aims at every
Ledger HWI supports (Nano S, Nano S Plus, Nano X over USB, Stax, Flex), but
only the Nano S will be tested on hardware at first.

## What a Ledger does differently from a Coldcard

1. **It must register a multisig wallet before it signs for it.** The
   Ledger's Bitcoin app (version 2.1 and later) shows the whole wallet on
   its screen (the quorum, then every co-signer's key, one by one), the
   user approves it, and the Ledger returns a 32-byte proof of registration
   (an HMAC made with a key only that Ledger's seed can produce). From then
   on it signs for that wallet whenever it is given the wallet and its
   proof, without showing the wallet again, and it recognizes the wallet's
   change as change.
2. **HWI's own signing re-registers every time.** `hwilib`'s `sign_tx`
   builds the wallet from the PSBT and calls `register_wallet` before every
   signature, so the user would approve the whole wallet each time. Sparrow
   avoids this by keeping the proof. SafeKeep does the same: its helper
   calls the Ledger client inside HWI (`hwilib.devices.ledger_bitcoin`)
   directly, registers once, and keeps the proof.
3. **No PIN or passphrase from the computer.** The PIN is entered on the
   Ledger. A passphrase is set up on the Ledger itself (Settings →
   Security → Passphrase), never sent by SafeKeep.
4. **No anti-tamper handshake.** The Coldcard proves over USB that it holds
   the paired master key (`check_mitm`). A Ledger has nothing like it. What
   ties a Ledger to its pairing is its master fingerprint and its BIP-48
   key, which are checked before every action. A registration proof also
   only works on the Ledger that made it.
5. **Old Bitcoin apps can't do this safely.** Bitcoin app 1.x and 2.0 use
   the old protocol, which can't register a multisig wallet and so can't
   tell change from a payment. SafeKeep refuses them with a message to
   update the app in Ledger Live (on an everyday computer, before the
   Ledger touches SafeKeep).

## What the user sees

**Pairing (Device Options → Ledger, as for the Coldcard):**
1. Plug in the Ledger, enter its PIN, open the Bitcoin app.
2. SafeKeep shows its fingerprint and its multisig key at the chosen
   BIP-48 path (m/48'/0'/0'/2' for native SegWit). The user checks the
   fingerprint against their records (Sparrow shows it too) and confirms.
3. SafeKeep saves the pairing: fingerprint and that key.

**Getting the Ledger's key for a new multisig wallet:** the same "read the
multisig key" button the Coldcard has, for building a wallet in SafeKeep's
Output Descriptor tool. Read-only; nothing is stored.

**Co-signing (PSBT Signer):** on the signed screen, next to "Sign with
Coldcard", a **Sign with Ledger** button appears when the transaction has an
input for the paired Ledger's fingerprint.
1. The first time for a wallet, SafeKeep explains: "Your Ledger will show
   this wallet's keys, one by one. Check each against your wallet's
   co-signers below, then approve." SafeKeep lists the same keys on its
   own screen. The Ledger asks for a name for the wallet (SafeKeep proposes
   the saved wallet's name, or "2 of 3 Multisig").
2. The Ledger shows the transaction: each payment, the fee. Change to the
   registered wallet isn't shown as a payment.
3. The signed transaction comes back, as with the Coldcard.

The Temporary Session's "Sign with Hardware Wallet" (pairing for this
session only) works the same way, with the registration kept in RAM.

## Where the wallet comes from

The Ledger registers exactly the wallet the transaction spends from, built
from what SafeKeep has already proven about the transaction:
`_psbtMultisigWalletBinding` checks that every input's co-signer keys derive
from the PSBT's global xpubs. The wallet is
`wsh(sortedmulti(M, [fp/path]xpub/**, …))` (or `sh(wsh(…))`) from those
proven xpubs. If the binding isn't `proven` (no global xpubs, say), the
Ledger button explains that the coordinator must include the wallet's
xpubs in the PSBT (Sparrow does by default) and stays off.

Kept registrations live with the pairing: for each, the wallet's policy
(its descriptor template and keys), its name, its id and the 32-byte proof.
The proof isn't secret (it only lets that one Ledger skip re-approval), but
it is checked: a proof from a different Ledger, or for a changed wallet, is
rejected by the Ledger itself, and SafeKeep then offers to register again.

## How it's built

### The helper: `usbbootdrive/safekeep-ledger.py`

A sibling of `safekeep-coldcard.py`, with the same rules: the request file
is untrusted data, read once and deleted; size-limited; validated field by
field; nothing in it is run as a command; a result is always written; every
result echoes `request_id`.

Actions:
- `detect`: the single connected Ledger: model, Bitcoin app name and
  version, fingerprint. Refuses a missing Bitcoin app, the testnet app, an
  app older than 2.1, or more than one Ledger.
- `pair`: re-detect, check the fingerprint and the BIP-48 key match what the
  user confirmed, save the pairing.
- `unpair`: delete the pairing and every kept registration.
- `xpub`: the key at one of the three BIP-48 paths only (as the Coldcard).
- `register`: register one multisig wallet (policy sent by the app; checked
  here: only `wsh(sortedmulti(...))` and `sh(wsh(sortedmulti(...)))`, 2 to
  15 keys, every key a mainnet xpub with origin, exactly one key the paired
  Ledger's), keep the returned proof.
- `sign`: check it's the paired Ledger, find the kept registration for the
  wallet named in the request, call `sign_psbt(psbt, wallet, hmac)`, add
  the returned signatures to the PSBT, and return it.

Errors: `bad_request`, `not_installed`, `not_paired`, `not_connected`,
`multiple_devices`, `app_not_open`, `app_too_old`, `wrong_device`,
`not_registered`, `refused`, `timeout`, `rejected`, `error`.

### The watcher

A Ledger Watcher in `safekeep-boot.sh`, a copy of the Coldcard Watcher's
pattern (`LEDGER_REQUEST.json` / `LEDGER_RESULT.json` in the download
folder), running the helper with `/opt/safekeep-hwi/bin/python3`.

### Libraries

None new. The pinned HWI 3.2.0 (`config/hwi-requirements.txt`, already on
the image for the Trezor) includes the Ledger client and its USB transport
(`hwilib/devices/ledger_bitcoin`, `ledgercomm`), and `hidapi`, which is
already pinned. Checked: the HWI 3.2.0 wheel on PyPI has the same SHA-256
as the pin. `safekeep-harden.sh`'s import check gains
`hwilib.devices.ledger`.

### USB: the HID lockdown exception

A Ledger is a USB HID device (vendor ID `2c97`), and SafeKeep turns off HID
devices plugged in after start-up (`85-safekeep-hid-lockdown.rules`). The
Coldcard gets through because the kernel's HID driver is told to **ignore**
its exact USB ID (`HID_QUIRK_IGNORE`), so nothing pretending to be a
Coldcard can ever type, and the helper talks to it directly through libusb.
The Ledger gets the same treatment:
- `usbhid quirks` entries for the Ledger's product IDs, in
  `/etc/modprobe.d/` and on the kernel command line (as the Coldcard's);
- a matching `GOTO="safekeep_hid_end"` line in the lockdown rule.

A Ledger's product ID changes with what it's doing: the high byte is the
model (`0x10` for the Nano S, `0x50` for the Nano S Plus, …) and the low
byte the set of USB interfaces turned on. Usbhid quirks match exact IDs, so
the list must cover every ID the device actually uses. **To be checked on
the owner's Nano S** with `lsusb`: on the dashboard, and with the Bitcoin
app open. The emulator can't show this.

A Ledger also has a FIDO (U2F) interface. With usbhid ignoring the device,
it never becomes a security key on SafeKeep, which is what we want.

## Tests

- **`safekeep-ledger.py` against Speculos**, Ledger's official emulator,
  running the real Bitcoin app (the release build for the Nano S model,
  downloaded from LedgerHQ/app-bitcoin-new and pinned by SHA-256 in the
  test). Speculos's automation presses the buttons. Cases: detect, pair,
  wrong device, xpub at each path and a refused path, register a 2-of-3
  (approved and declined), sign with the kept registration, sign after
  the registration was deleted, a stale proof, the old 1.x protocol
  refused, request-file validation (oversized, bad JSON, extra fields).
  Speculos only runs in this development container and CI; it never goes
  on the image.
- **App side**, as for the Coldcard: the cosign card shows Sign with Ledger
  only for a transaction with the paired Ledger's key; the first-time
  registration explanation; a transaction whose wallet binding isn't
  proven keeps the button off.
- **OS checks** in `test-os-lockdown.mjs`: the usbhid quirk and the
  lockdown exception list the same product IDs, and the image's HWI imports
  `hwilib.devices.ledger`.
- **On hardware (owner):** the Nano S on a developer build: plug in after
  start-up, pair, register a 2-of-3 made in Sparrow, co-sign, unplug and
  re-plug. Before any release.

## Decisions for the owner

1. **Registration only when co-signing, or also from Device Options?**
   Proposed: when co-signing, the first time a wallet is seen (the
   transaction is there to prove the wallet). A "Register a saved multisig
   wallet" button in Device Options could come later.
2. **Nano S limits.** The Nano S has the least memory of any Ledger. Its
   Bitcoin app may cap a wallet's number of keys or reject some wallets.
   Proposed: find the limit in Speculos and state it in the app, rather
   than design around it.
3. **Which Bitcoin app versions.** Proposed: 2.1 or later (the new
   protocol), refuse older. Ledger no longer updates the original Nano S;
   the owner's device will show which version it has.
4. **Taproot multisig** (`tr(...)` with `multi_a`) needs Bitcoin app 2.1+
   on newer Ledgers and isn't in SafeKeep's multisig tools yet. Proposed:
   out of scope.
5. **Testnet** is out of scope, as for the Coldcard.

## Not in scope

Single-key signing with a Ledger (it would hold the vault seed's role,
which is the Trezor's), Ledger Live, firmware or app installation (done on
an everyday computer), the Ledger's own backup or recovery services, and
Bluetooth (the Nano X is used over USB only; SafeKeep's image has no
Bluetooth).
