#!/usr/bin/env python3
"""
safekeep-flash-drive — carry transactions on a second flash drive.

    safekeep-flash-drive.py scan STATE.json
    safekeep-flash-drive.py request REQUEST.json RESULT.json

SIGNING_DRIVE_DESIGN.md. Run as root by safekeep-boot.sh's Flash Drive
Watcher, in a normal boot with the vault unlocked or in a Temporary Session
(it never touches the vault).

scan     Find the flash drive (see "Which drive" below), mount it read-only
         at MNT if it isn't, and write STATE.json for the app:
           {"present": true, "label": "...", "fs": "exfat",
            "files": [{"name", "size", "mtime"}, ...], "others": 0}
           {"present": false}
         If the drive at MNT has gone (unplugged), MNT is unmounted.
request  Do what REQUEST.json asks (it's deleted once read) and write
         RESULT.json with the same request_id:
           {"action": "read",  "name": "tx.psbt"}
             → {"ok": true, "name", "b64"}            the file's bytes
           {"action": "write", "name": "tx.psbt", "psbt_b64": "..."}
             → {"ok": true, "name": "tx-signed.psbt"} then the drive is
               unmounted and powered off, so it can be unplugged.

Which drive: a USB disk that isn't the running SafeKeep drive and holds no
SafeKeep or LUKS partition (a spare SafeKeep drive is ignored), with a
FAT32 or exFAT file system (the disk itself, or its first such partition).
With several, the first; the others are counted, not used.

Safety: a plugged-in drive is untrusted. It's mounted read-only with
nosuid,nodev,noexec and remounted read-write only while the signed file is
written. Only regular files at the top of the drive, named .psbt, .txn or
.txt, at most 4 MB, whose contents are a PSBT, are listed or read. Writing
creates a new file only (never replaces one), under a fixed pattern, then
syncs, reads it back and compares. Nothing else on the drive is changed.

Tests (usbbootdrive/tests/test-flash-drive.py) set SAFEKEEP_FLASH_FAKE_DIR
to a plain folder that stands in for the mounted drive, and
SAFEKEEP_FLASH_LSBLK to a file of `lsblk -J` output, to test choosing a
drive without real disks.
"""
import base64
import json
import os
import re
import stat
import subprocess
import sys

MNT = os.environ.get('SAFEKEEP_FLASH_MNT', '/run/safekeep-flash')
FAKE_DIR = os.environ.get('SAFEKEEP_FLASH_FAKE_DIR', '')
LSBLK_FILE = os.environ.get('SAFEKEEP_FLASH_LSBLK', '')
MAX_BYTES = 4 * 1024 * 1024
MAX_FILES = 50
MAX_REQUEST = 6 * 1024 * 1024
FS_OK = ('vfat', 'exfat')
SAFEKEEP_LABELS = ('safekeep-os', 'safekeep-data', 'SK-EFI')
EXTS = ('.psbt', '.txn', '.txt')
NAME_OK = re.compile(r'^[^/\x00-\x1f\x7f]{1,120}$')
PSBT_MAGIC = b'psbt\xff'


def write_json(path, obj):
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(obj, f)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def run(args):
    return subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)


# ---- Which drive -------------------------------------------------------

def lsblk():
    if LSBLK_FILE:
        with open(LSBLK_FILE) as f:
            return json.load(f)
    r = run(['lsblk', '-J', '-b', '-o', 'NAME,PATH,TYPE,TRAN,FSTYPE,LABEL,PARTTYPE,MOUNTPOINTS,SIZE'])
    return json.loads(r.stdout) if r.returncode == 0 else {'blockdevices': []}


def _parts(disk):
    return disk.get('children') or []


def _mounts(dev):
    m = dev.get('mountpoints')
    if m is None:
        m = [dev.get('mountpoint')]
    return [x for x in m if x]


ESP_TYPE = 'c12a7328-f81f-11d2-ba4b-00a0c93ec93b'   # EFI system partition


def _is_esp(d):
    """The small hidden EFI partition a Mac (or a PC) puts first on a GPT disk."""
    return (str(d.get('parttype') or '').lower() == ESP_TYPE
            or (d.get('label') or '').upper() == 'EFI' and int(d.get('size') or 0) < 1024 ** 3)


def candidates(tree=None, report=None):
    """[(device path, fstype, label)] of usable flash drives, in order.
    With a report dict, also notes a USB drive that can't be used and why."""
    out = []
    for disk in (tree or lsblk()).get('blockdevices', []):
        if disk.get('type') != 'disk' or disk.get('tran') != 'usb':
            continue
        everything = [disk] + _parts(disk)
        # Never the running SafeKeep drive, nor any other SafeKeep drive.
        if any((d.get('label') in SAFEKEEP_LABELS) or d.get('fstype') == 'crypto_LUKS'
               or any(m == '/cdrom' or m.startswith('/media/.safekeep') or m == '/' for m in _mounts(d))
               for d in everything):
            continue
        # The file system to use: FAT32 or exFAT, never the EFI partition; with
        # several, the largest (a Mac's "ExFAT" drive is EFI + one big exFAT).
        fs = [d for d in (_parts(disk) or [disk]) if d.get('fstype') in FS_OK and not _is_esp(d)]
        fs.sort(key=lambda d: -int(d.get('size') or 0))
        if fs:
            out.append((fs[0].get('path'), fs[0].get('fstype'), fs[0].get('label') or ''))
        elif report is not None and 'unusable' not in report:
            kinds = [d.get('fstype') for d in (_parts(disk) or [disk]) if d.get('fstype') and not _is_esp(d)]
            report['unusable'] = (kinds[0] if kinds else 'unformatted')[:20]
    return out


def mounted_source():
    if FAKE_DIR:
        return 'fake' if os.path.isdir(FAKE_DIR) else ''
    r = run(['findmnt', '-rno', 'SOURCE', '--mountpoint', MNT])
    return r.stdout.strip().splitlines()[0] if r.returncode == 0 and r.stdout.strip() else ''


def unmount(lazy=False):
    if FAKE_DIR:
        return
    run(['umount'] + (['-l'] if lazy else []) + [MNT])


def mount_ro(dev, fstype):
    if FAKE_DIR:
        return True
    os.makedirs(MNT, mode=0o700, exist_ok=True)
    opts = 'ro,nosuid,nodev,noexec,noatime,uid=0,gid=0,umask=077'
    return run(['mount', '-t', fstype, '-o', opts, dev, MNT]).returncode == 0


def drive_dir():
    return FAKE_DIR or MNT


# ---- Files ---------------------------------------------------------------

def looks_like_psbt(head):
    if head.startswith(PSBT_MAGIC):
        return True
    t = head.lstrip()
    return t.startswith(b'cHNidP') or t[:8].lower() == b'70736274'


def list_files():
    out = []
    d = drive_dir()
    try:
        entries = list(os.scandir(d))
    except OSError:
        return out
    for e in entries:
        n = e.name
        if n.startswith('.') or not NAME_OK.match(n) or not n.lower().endswith(EXTS):
            continue
        try:
            st = e.stat(follow_symlinks=False)
        except OSError:
            continue
        if not stat.S_ISREG(st.st_mode) or st.st_size == 0 or st.st_size > MAX_BYTES:
            continue
        try:
            with open(os.path.join(d, n), 'rb') as f:
                head = f.read(64)
        except OSError:
            continue
        if not looks_like_psbt(head):
            continue
        out.append({'name': n, 'size': st.st_size, 'mtime': int(st.st_mtime)})
    out.sort(key=lambda x: (-x['mtime'], x['name']))
    return out[:MAX_FILES]


# ---- Commands ------------------------------------------------------------

def scan(state_path):
    report = {}
    found = [('fake', 'vfat', 'FAKE')] if FAKE_DIR and os.path.isdir(FAKE_DIR) else ([] if FAKE_DIR else candidates(report=report))
    src = mounted_source()
    if src and src not in [c[0] for c in found]:
        unmount(lazy=True)          # its drive was unplugged
        src = ''
    if not found:
        # A USB drive is in but can't be used: say what it is, so the app
        # can explain (e.g. formatted as APFS or Mac OS Extended).
        write_json(state_path, {'present': False, 'unusable': report['unusable']} if report.get('unusable') else {'present': False})
        return
    dev, fstype, label = found[0]
    if src != dev:
        if src:
            unmount(lazy=True)
        if not mount_ro(dev, fstype):
            write_json(state_path, {'present': False, 'error': 'The flash drive couldn’t be opened.'})
            return
    write_json(state_path, {'present': True, 'label': label[:40], 'fs': fstype,
                            'files': list_files(), 'others': len(found) - 1})


def signed_name(original):
    stem = os.path.splitext(os.path.basename(original or ''))[0]
    stem = re.sub(r'[^A-Za-z0-9._ -]', '', stem).strip(' .')[:80]
    stem = re.sub(r'-signed(-\d+)?$', '', stem) or 'transaction'
    return stem + '-signed'


def do_read(req):
    name = req.get('name')
    if not isinstance(name, str) or name not in [f['name'] for f in list_files()]:
        return {'ok': False, 'error': 'That file isn’t on the flash drive any more.'}
    path = os.path.join(drive_dir(), name)
    with open(path, 'rb') as f:
        data = f.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES or not looks_like_psbt(data[:64]):
        return {'ok': False, 'error': 'That file isn’t a transaction SafeKeep can read.'}
    return {'ok': True, 'name': name, 'b64': base64.b64encode(data).decode('ascii')}


def do_write(req):
    b64 = req.get('psbt_b64')
    if not isinstance(b64, str):
        return {'ok': False, 'error': 'Nothing to save.'}
    try:
        data = base64.b64decode(b64, validate=True)
    except ValueError:
        return {'ok': False, 'error': 'Nothing to save.'}
    if not data.startswith(PSBT_MAGIC) or len(data) > MAX_BYTES:
        return {'ok': False, 'error': 'That isn’t a signed transaction.'}
    if not mounted_source():
        return {'ok': False, 'error': 'No flash drive is plugged in.'}
    stem = signed_name(req.get('name') if isinstance(req.get('name'), str) else '')
    d = drive_dir()
    if not FAKE_DIR and run(['mount', '-o', 'remount,rw', MNT]).returncode != 0:
        return {'ok': False, 'error': 'The flash drive can’t be written to (is it locked?).'}
    name = None
    try:
        for i in range(1, 100):
            cand = stem + ('' if i == 1 else '-%d' % i) + '.psbt'
            try:
                fd = os.open(os.path.join(d, cand), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError:
                continue
            with os.fdopen(fd, 'wb') as f:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            name = cand
            break
        if not name:
            return {'ok': False, 'error': 'Too many signed copies of this transaction on the flash drive.'}
        dfd = os.open(d, os.O_RDONLY)
        try:
            os.fsync(dfd)
        except OSError:
            pass
        finally:
            os.close(dfd)
    except OSError as e:
        return {'ok': False, 'error': 'Saving didn’t finish (%s). Plug the flash drive in again and save again.' % e.strerror}
    finally:
        if not FAKE_DIR:
            run(['mount', '-o', 'remount,ro', MNT])
    os.sync()
    try:
        with open(os.path.join(d, name), 'rb') as f:
            back = f.read(MAX_BYTES + 1)
    except OSError:
        back = b''
    if back != data:
        return {'ok': False, 'error': 'The saved file didn’t read back correctly. Save again, or use the QR code.'}
    ejected = eject()
    return {'ok': True, 'name': name, 'ejected': ejected}


def eject():
    """Unmount, then power the drive off so it can be pulled out."""
    if FAKE_DIR:
        return True
    src = mounted_source()
    unmount()
    if mounted_source():
        return False
    disk = run(['lsblk', '-no', 'PKNAME', src]).stdout.strip().splitlines() if src else []
    name = disk[0] if disk and disk[0] else os.path.basename(src)
    try:
        with open('/sys/block/%s/device/delete' % os.path.basename(name), 'w') as f:
            f.write('1\n')
    except OSError:
        pass
    return True


def request(req_path, result_path):
    try:
        with open(req_path, 'rb') as f:
            raw = f.read(MAX_REQUEST + 1)
    except OSError:
        raw = b''
    try:
        os.remove(req_path)
    except OSError:
        pass
    rid = None
    try:
        req = json.loads(raw.decode('utf-8')) if len(raw) <= MAX_REQUEST else None
        if not isinstance(req, dict):
            raise ValueError
        rid = req.get('request_id') if isinstance(req.get('request_id'), str) and re.fullmatch(r'[0-9a-f]{8,64}', req.get('request_id')) else None
        action = req.get('action')
        if action == 'read':
            result = do_read(req)
        elif action == 'write':
            result = do_write(req)
        else:
            result = {'ok': False, 'error': 'Unknown request.'}
    except (ValueError, UnicodeDecodeError):
        result = {'ok': False, 'error': 'The request is invalid.'}
    except Exception as e:  # never leave the app waiting
        result = {'ok': False, 'error': 'The flash drive helper stopped: %s' % type(e).__name__}
    result['request_id'] = rid
    write_json(result_path, result)


def main():
    if len(sys.argv) == 3 and sys.argv[1] == 'scan':
        scan(sys.argv[2])
    elif len(sys.argv) == 4 and sys.argv[1] == 'request':
        request(sys.argv[2], sys.argv[3])
    else:
        print('usage: safekeep-flash-drive.py scan STATE.json | request REQUEST.json RESULT.json', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
