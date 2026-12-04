# Design note: carrying transactions on a second flash drive

Status: **built** (Dec 2, 2026) and merged to `main` (#145, Dec 4);
tested by the owner on his hardware with an exFAT flash drive made on the
Mac, in normal boots and Temporary Sessions. `usbbootdrive/safekeep-flash-drive.py` (root helper, tests in
`usbbootdrive/tests/test-flash-drive.py`), the Flash Drive Watcher in
`safekeep-boot.sh`, and the PSBT Signer's screens (`test-psbt-flash-drive.mjs`).
Built as designed, except: no udev rule (the watcher looks at the computer's
disks every 2 s, and again for 10 s after a change); eject is unmount plus
the kernel's `device/delete`, not udisks. The owner took every
proposal under "Decisions", and chose to call it simply "flash drive" in
the app.

## The idea

Signing real transactions with Sparrow showed that QR codes work but a file
is sometimes easier, for a large transaction above all. Today the only file
routes are the Transfer Drive (a partition of the SafeKeep flash drive
itself) and the Courier. This adds a third: **any ordinary USB flash drive,
plugged into the SafeKeep computer while SafeKeep runs**, that carries
transaction files between SafeKeep and the wallet. Coldcard does the same
with its microSD card.

In the app it's simply **the flash drive** ("Transactions on the flash
drive", "Save to the flash drive"). This note says "Signing Drive" for it.

## Why not take the SafeKeep flash drive itself out

Discussed Dec 2 and rejected:
- SafeKeep reads its operating system from that drive as it runs (casper,
  no `toram`) and the vault is open on it: pulling it out crashes SafeKeep
  and can corrupt the vault. Running from memory (`toram`) needs about 2 GB
  more RAM, a much slower start, and still a Lock before every removal.
- More importantly, the drive holding the vault and the operating system
  would go into an everyday, online computer for every transaction, where
  malware could change SafeKeep's own files on it (Secure Boot checks the
  boot loader and kernel, not the rest). Today it goes there only now and
  then, for an update or a backup.

A second, cheap drive that holds nothing but transaction files keeps the
SafeKeep drive in the offline computer.

## Mixing directions freely

Each direction is chosen on its own (owner, Dec 2):

| Into SafeKeep (unsigned) | Back to the wallet (signed) |
|---|---|
| QR code (as now) | QR code, in the wallet's format (as now, v1.71) |
| **Signing Drive** (new) | **Save to the Signing Drive** (new) |
| Transfer Drive, Courier (as now) | Courier file, Transfer Drive (as now) |

Nothing ties the way back to the way in. For example: the drive in, a QR
code back (the drive travels one way only), or a QR code in and the drive
back (a large transaction that's slow to scan into Sparrow).

## How it works for the user

1. In Sparrow, save the unsigned transaction to the flash drive as a
   `.psbt` file (Sparrow's Save Transaction; exact menu to confirm).
2. Plug the drive into the SafeKeep computer, with the PSBT Signer open
   (or open it afterwards). SafeKeep shows **Transactions on the flash
   drive**: each file's name, size and date. Pick one. SafeKeep copies it
   into memory at once, so the drive can be unplugged straight away if the
   way back is a QR code.
3. Review and sign, as now.
4. On the signed screen, two ways back side by side:
   - the QR code, in the format of the wallet chosen (v1.71), and
   - **Save to the flash drive**, shown whenever a Signing Drive is
     plugged in (whatever way the transaction came in). SafeKeep writes the
     signed file next to the original, checks it reads back identically,
     and ejects the drive by itself. The screen says "don't unplug" for
     the second or two this takes, then "You can unplug the flash drive".

**No Eject button** (owner, Dec 2). The drive can be pulled out at any
moment except during a save: while listing and after picking a file it's
mounted read-only and the file is already in memory, so nothing is waiting
to be written. SafeKeep notices it's gone, unmounts it and clears the list.
Pulled out mid-save, the signed file on the drive may be damaged: SafeKeep
says the save didn't finish, and the transaction is still signed in
SafeKeep, to save again or show as a QR code.
5. On the Mac, open the signed file in Sparrow (File → Open Transaction →
   From File; to confirm) and broadcast.

If no drive is plugged in, the signed screen looks as it does now.

## What SafeKeep accepts as a Signing Drive

A USB mass-storage device plugged in after startup that is:
- **not the SafeKeep flash drive** (never the disk that holds the running
  `safekeep-os` partition), and **not another SafeKeep flash drive**: any
  disk with a `safekeep-os`, `safekeep-data`, `SK-EFI` or LUKS partition is
  ignored, so a spare SafeKeep drive can't be mistaken for it;
- **FAT32 or exFAT** (what Macs and PCs write; also what Sparrow's
  computer will have). Other file systems are not mounted: each file system
  is kernel code that a crafted drive could attack, and these two are the
  ones SafeKeep already uses for the Transfer Drive;
- one partition (or an unpartitioned file system); with several, the first
  FAT32/exFAT one, and the screen says which.

Only one Signing Drive at a time. A second one plugged in is ignored until
the first is ejected (the screen says so).

## Safety

A flash drive is something the user plugs in, so it's treated as hostile:
- **Pretending to be a keyboard or mouse:** already blocked (late USB
  input devices are switched off, `85-safekeep-hid-lockdown.rules`).
- **Pretending to be a network adapter:** no network drivers exist.
- **A crafted file system:** mounted only by SafeKeep's own root helper
  (no automounter), FAT32/exFAT only, **read-only** while reading, with
  `nosuid,nodev,noexec`, and never while the vault is locked (in a
  Temporary Session: for the whole session; see the end). The kernel's file-system code has Ubuntu's security
  fixes since v1.70.
- **Files:** only regular files (no links) in the drive's top folder,
  named `*.psbt` or `*.txn` (decision below), each at most 4 MB; at most
  50 listed. Their contents go to the PSBT Signer's existing parser (the
  same checks as a scanned or Transfer Drive PSBT), never run.
- **Writing:** the drive is remounted read-write only for the moment of
  saving, and only the signed file is written: a new file, never over an
  existing one, under a fixed name pattern; then synced, read back and
  compared, and the drive unmounted. Nothing else on the drive is changed
  or deleted.
- **Nothing from the vault** is ever written there: no seed, no
  passphrase, no saved wallet, no logs.
- The app never sees the drive's file system: the root helper lists the
  files, copies the chosen one into the vault's request area, and writes
  the signed file from a request (the same request/result pattern as the
  Transfer Drive and Documents).

## How it's built

- **`safekeep-signing-drive.py`** (new root helper, like
  `safekeep-documents.py`): `scan` (find a candidate drive, check the rules
  above, mount read-only to a private folder, list the files into a result
  file, keep it mounted read-only), `read NAME` (copy one file, size-checked,
  into the app's request area), `write NAME` (remount read-write, write the
  signed PSBT, sync, read back, compare), `eject` (unmount, then power the
  drive off with `udisksctl power-off` or the sysfs `remove`).
- **Detection:** a udev rule on `block` `add`/`remove` for USB disks
  touches a flag; a watcher in `safekeep-boot.sh` (normal boots only, vault
  unlocked) runs `scan` and writes the result the app polls, as the other
  watchers do. Unplugging is detected the same way and clears the list.
- **App:** a "Transactions on the flash drive" card in the PSBT Signer's
  scan step, and "Save to the flash drive" on the signed screen, through
  new `SafeKeepOS` calls (`listSigningDrive`, `readFromSigningDrive`,
  `saveToSigningDrive`, `ejectSigningDrive`).
- **No change** to how SafeKeep finds its own Transfer Drive (by the
  running drive, never by label alone).

## Decisions for the owner

1. **Name in the app:** "Signing Drive", "Transaction Drive", or simply
   "flash drive" in the texts ("Transactions on the flash drive", "Save to
   the flash drive")? The last needs no new term to learn.
2. **Signed file name:** Coldcard writes `NAME-signed.psbt`, and Sparrow
   opens any `.psbt`. Proposed: the same, adding `-2`, `-3` if that name
   exists.
3. **File types read:** `.psbt` only, or also `.txn` and `.txt` (Coldcard
   and some wallets save base64 or hex text)? Proposed: `.psbt`, `.txn`,
   and `.txt` only when its content is a PSBT.
4. **Folders:** only the drive's top folder, or also one level of folders?
   Proposed: top folder only (simplest to explain: "save it at the top of
   the flash drive").
5. **Eject after saving:** always, or ask? Proposed: always (it's then
   safe to unplug, and the drive is out of reach).
6. **The Transfer Drive in the same list:** also show `.psbt` files from
   the Transfer Drive in "Transactions on the flash drive"? Proposed: yes,
   as a second section ("On the Transfer Drive"), since it already works
   for files and some users carry transactions there.

## Tests

- The helper on disk images through loop devices (as
  `test-grow-transfer.py` does): FAT32 and exFAT accepted; ext4, NTFS and
  LUKS refused; a SafeKeep-labeled drive ignored; the running drive never
  touched; links, folders, oversized and wrongly named files not listed;
  read-only while listing (a write fails); writing makes a new file only,
  never overwriting, reads back equal; eject unmounts.
- In the built app: the card lists files; picking one ingests it like a
  scanned PSBT; "Save to the flash drive" appears only with a drive
  present, alongside the QR code, for any way in; mixing directions (drive
  in, QR back; QR in, drive back).
- Lockdown checks: no automount, mount options, only in a normal boot with
  the vault unlocked.
- On real hardware: a FAT32 and an exFAT flash drive made on the Mac,
  Sparrow → drive → SafeKeep → drive → Sparrow, and drive in / QR back;
  unplugging at each step; a second SafeKeep drive plugged in is ignored.

## Temporary Sessions (owner, Dec 3)

First built for normal boots only, a cautious choice with no technical
need: the flash drive never touches the vault. Now it also works in a
Temporary Session, where signing with a seed kept only in memory is just
where an easy way to carry the transaction helps. The watcher runs for the
whole session; its requests come through the RAM signal folder (Chromium's
download folder there), as the Coldcard's do.
