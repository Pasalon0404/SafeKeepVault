# The app's browser and root: options

Status: **proposal, nothing built** (Dec 22, 2026). Decision needed at the end.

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
   links, or a planted link could point a root write somewhere else. This needs
   a review of every watcher in `safekeep-boot.sh` and its helpers.
6. **The display.** The browser can still send clicks and keys to other windows
   on the same screen, such as passphrase dialogs. B doesn't fix that.

A separate network space for the browser, with no interfaces at all, would be
an easy addition. Untested.

## If we do B

1. **Watcher review first** (point 5). It helps by itself and changes no
   behavior.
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

## Recommendation

**Do step 1, the watcher review. Then decide on the rest of B.** Don't do C.

B is a modest gain for moderate work, and its main risk is something quietly
not saving. The review is useful either way, because the watchers are where a
file from outside meets root.

## Decision needed

- (a) Step 1 only, then decide (recommended)
- (b) All of B
- (c) Leave it as it is
