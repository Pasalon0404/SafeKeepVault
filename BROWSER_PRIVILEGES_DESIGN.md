# The app's browser and root: options

Status: **option B not built** (Dec 22, 2026). The watcher review is done
(Dec 24, below). Its advice: stop here. Decision needed at the end.

## Read this first: it was decided before

On Nov 17, 2026 the owner decided not to move Chromium off root or turn on its
sandbox (`PROJECT_NOTES.md`, open item 4), after looking at it several times.
The reasons still hold:

- No outside code runs. There is no network and only our `boot.html` loads.
  What's left is a flaw in Chromium itself, set off by a camera frame or a file
  the user brings in (an image, a PDF, a PSBT).
- **It can't protect the seeds.** The app must read and write the vault, so
  whoever controls the browser can too, whatever account it runs as.
- Changing the account touches every feature that saves a file, and can break
  them silently.

This note doesn't argue with that. It adds an option that wasn't considered
then, which avoids the third problem: **keep the root account, remove its
powers.**

## What an attacker gains today

Suppose a malicious file takes over the browser while the vault is open.

| | Today | With any option below |
|---|---|---|
| Read the seeds and vault | Yes | **Yes** |
| Show or change what's on screen | Yes | **Yes** |
| Put stolen data on the Transfer Drive | Yes | **Yes** |
| Rewrite the operating system on the flash drive, so it stays compromised after a restart | Yes | No |
| Turn off the firewall, load drivers, change kernel settings | Yes | No |
| Read other programs' memory (the passphrase helpers) | Yes | No |

So the gain is one thing: **a break-in ends when the computer is turned off.**
Signed updates don't give that, because signatures are checked when an update
is installed, not at each start. It's worth having, but it is not protection
for seeds that were open at the time.

## The options

### A. Leave it as it is

No work, no risk. The README already says the browser runs as root.

### B. Keep root, remove its powers

Start Chromium as root in its own restricted space:

- no capabilities, and no way to get them back (`setpriv`, `no_new_privs`);
- every folder read-only, except the few the browser writes to;
- no access to disks, only to the camera, sound and basic devices.

The account stays the same, so files keep their owner and permissions, the
watchers in `safekeep-boot.sh` stay as they are, and the browser still reads
the vault's private files. Chromium's own sandbox stays off.

**Tried** (Dec 22, in a container, with Chromium 158 and a test page, not the
real app or flash drive). With no capabilities and the system read-only:

- it started, read a file only root may read, and saved a request file, as in
  an unrestricted run;
- writing to `/usr/local`, mounting, making a disk device and entering the
  system's own space were all refused.

**Not tried:** the camera, sound, file pickers, X dialogs, the real app, and
blocking disks (the container blocks them for everything, so it proves
nothing).

### C. A separate account, plus Chromium's sandbox

The full version: a non-root account, an AppArmor profile allowing user
namespaces, and `--no-sandbox` removed from both places. Chromium's sandbox
would also hold a flaw in its page code before it reaches the browser process.

It means giving that account access to vault folders, results, the X display,
camera and sound, and changing who owns the files the watchers and helpers
write. That is what was turned down in November, and the seeds are still
reachable. Nothing new argues for it.

## What B must get right

Removing capabilities alone isn't enough: a process that is still root *owns*
most of the system's files and may write to them. Each of these is a way out
if missed:

1. **`/proc/sys`, `/sys` and the cgroup folders** read-only. Setting
   `core_pattern`, for example, makes the kernel run a program with full power.
   The prototype didn't cover these.
2. **systemd and D-Bus sockets** hidden (`/run/systemd/private`, the system
   bus). Through them root can ask for any service to be started.
3. **Disks** blocked by device type rather than by name, so the flash drive's
   own partitions are covered and a camera plugged in later still works.
4. **Folders it may write**: the download folder (`seeds/`, or
   `/tmp/safekeep-signals` in a Temporary Session), the profile folder and
   `/dev/shm`. The rest of the vault can be read-only to the browser, since the
   watchers write it. The Transfer Drive and flash drives are mounted while the
   app runs, so they must still appear inside.
5. **The watchers become the boundary.** They run with full power on files the
   browser wrote. They already check the contents, but each one must also refuse
   links, or a planted link could point a root write somewhere else. The
   review below lists where.
6. **The display.** The browser can still send clicks and keys to other windows
   on the same screen, such as passphrase dialogs. B doesn't fix that.

A separate network space for the browser, with no interfaces at all, would be
an easy addition. Untested.

## If we do B

1. **Close the link problems** listed in the watcher review below.
2. **The launcher**: one small script that starts Chromium restricted, checks
   from inside that the restrictions hold, and otherwise stops at the existing
   diagnostic screen. It never falls back to an unrestricted start silently.
3. **Tests**: the launcher's restrictions in `run-tests.sh`, tried as attacks
   (write to the system, `/proc/sys`, the sockets, a disk).
4. **On the ZBook**, on a spare flash drive, before any release: both kinds of
   session, camera, sound, every save, backup and restore, documents, Transfer
   Drive, flash drives, COLDCARD, Trezor, security key, USB printing, update,
   lock, factory reset, shutdown.

It ships by itself, not with other changes. The previous version stays in the
other OS slot, so a bad start can go back to it.

## Watcher review (Dec 24, 2026)

Every watcher in `safekeep-boot.sh` was read, with the file handling of the
Python helpers they call. The question: can a file the browser saves, or one
that comes from outside, make root do something it shouldn't?

### From outside: nothing that reaches past the vault

Requests are read as data, never run. Sizes, names and fields are checked, and
no file name or text from a request reaches a shell as code. A backup holding
links is refused by 7-Zip 23.01 itself (tried; it's the version in Ubuntu
24.04), and the copy step skips links as well. The Transfer Drive and flash
drives are exFAT or FAT32, which have no links.

One small gap, **fixed**: when Restore had to unpack a backup a second time, a
`.probe_root` file inside the backup could name another folder to copy from.

### Found on the way: Restore lost data (fixed)

Not security problems, but worse for users. In v1.69 to v1.75 (since
`391a80b`, Nov 23), Restore:

- **left out the Seed Vault.** The backup holds it, Restore skipped it as "not
  seed data", deleted the one on the flash drive, and reported success. The
  seeds are still in the backup file: restoring it again with the fix brings
  them back.
- **deleted the vault marker** (`.vault-sentinel.json`) that the app checks
  before saving, so after the reload saves are refused until SafeKeep is
  restarted or locked and unlocked.
- **deleted the request folder** when the backup had no seed in it, so the
  result couldn't be written and the app reports a timeout, although the data
  was restored.

`tests/test-restore-watcher.py` runs the real watcher from start to finish on
real backups. It fails on the old code.

### From a browser that has been taken over

**These matter only with option B.** Today such a browser is already root and
needs no tricks. With B, each of these would be a way out. The first three were
tried in a scratch folder and work:

| Where | What a planted link does |
|---|---|
| `shred` on request files (Seed Vault, Seed Storage, Trezor replies, power action) | Overwrites the file the link points to |
| Results written into `seeds/` with `>` (backup, restore) | Overwrites the file the link points to |
| Note router's `mv` into `codex/` and the other folders | With a link to a folder as the target, drops the file there |
| `seed-vault.json.tmp`, `RESTORE_CHECK_RESULT.json.tmp` in `seeds/` | Overwrites the file the link points to |
| Coldcard and Trezor helpers zeroing a request before deleting it | Zeroes the file the link points to |
| Transfer Drive "write" (`cp`) | Copies a file only root can read to the Transfer Drive |
| Boot: the vault marker and Transfer Drive path written into `seeds/` | A link left from an earlier session is written through |
| Temporary Session: results and requests share `/tmp/safekeep-signals` | Every result file there is exposed the same way |

The fix, if B is built: move each request into a root-only folder before
looking at it, refuse anything that isn't a plain file, write results to a new
file there and rename them into place, clear links from `seeds/` at boot, and
give Temporary Sessions a request folder of their own. Checking for a link and
then using the file isn't enough, because it can be swapped in between.

## Recommendation

**Stop here (c).** The link fixes would touch nearly every feature that saves,
and gain nothing unless B is built too. B itself is a modest gain that doesn't
protect the seeds. An earlier version of this note said the review's fixes
would help on their own; for the link problems, that was wrong.

## Decision needed

- (b) All of B, starting with the link fixes above
- (c) Leave it as it is (recommended)
