"""
Tests for safekeep-flash-drive.py (SIGNING_DRIVE_DESIGN.md).

    PYTHONDONTWRITEBYTECODE=1 python3 usbbootdrive/tests/test-flash-drive.py

A plain folder stands in for the mounted flash drive
(SAFEKEEP_FLASH_FAKE_DIR), and saved `lsblk -J` output stands in for the
computer's disks (SAFEKEEP_FLASH_LSBLK). Mounting itself (read-only,
nosuid,nodev,noexec; remount read-write only to save) is checked by
test-os-lockdown.mjs and on real flash drives.
"""
import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
HELPER = os.path.join(HERE, '..', 'safekeep-flash-drive.py')

passed = failed = 0


def ck(name, ok, detail=''):
    global passed, failed
    if ok:
        passed += 1
        print('  [PASS] ' + name)
    else:
        failed += 1
        print('  [FAIL] ' + name + ('  → ' + str(detail)[:400] if detail else ''))


root = tempfile.mkdtemp(prefix='flash-drive-')
DRIVE = os.path.join(root, 'drive')
os.makedirs(DRIVE)
STATE = os.path.join(root, 'state.json')
RESULT = os.path.join(root, 'result.json')
REQ = os.path.join(root, 'FLASH_REQUEST.json')
ENV = dict(os.environ, SAFEKEEP_FLASH_FAKE_DIR=DRIVE, SAFEKEEP_FLASH_MNT=os.path.join(root, 'mnt'))

PSBT = b'psbt\xff' + bytes(range(256)) * 4
SIGNED = b'psbt\xff' + b'signed' + bytes(200)


def put(name, data):
    with open(os.path.join(DRIVE, name), 'wb') as f:
        f.write(data)


def run(*args, env=None):
    return subprocess.run([sys.executable, '-I', HELPER] + list(args), capture_output=True, text=True, env=env or ENV)


def scan():
    run('scan', STATE)
    return json.load(open(STATE))


def req(obj):
    obj = dict(obj, request_id='0123456789abcdef')
    with open(REQ, 'w') as f:
        json.dump(obj, f)
    r = run('request', REQ, RESULT)
    out = json.load(open(RESULT))
    out['_req_left'] = os.path.exists(REQ)
    out['_rc'] = r.returncode
    return out


print('1. Listing the drive')
put('send-to-mom.psbt', PSBT)
put('coldcard.txn', base64.b64encode(PSBT))
put('hex.txt', PSBT.hex().encode())
put('notes.txt', b'grocery list')
put('photo.jpg', b'\xff\xd8\xff')
put('._send-to-mom.psbt', PSBT)                    # macOS AppleDouble
put('empty.psbt', b'')
put('huge.psbt', PSBT + bytes(4 * 1024 * 1024))
put('fake.psbt', b'not a transaction')
os.makedirs(os.path.join(DRIVE, 'folder.psbt'))
os.makedirs(os.path.join(DRIVE, 'sub'))
with open(os.path.join(DRIVE, 'sub', 'nested.psbt'), 'wb') as f:
    f.write(PSBT)
outside = os.path.join(root, 'outside.psbt')
with open(outside, 'wb') as f:
    f.write(PSBT)
os.symlink(outside, os.path.join(DRIVE, 'link.psbt'))
st = scan()
names = sorted(f['name'] for f in st.get('files', []))
ck('present, with the transactions only', st.get('present') is True and names == ['coldcard.txn', 'hex.txt', 'send-to-mom.psbt'], st)
ck('not listed: other files, hidden, empty, over 4 MB, not a PSBT, folders, subfolders, links',
   not any(n in names for n in ['notes.txt', 'photo.jpg', '._send-to-mom.psbt', 'empty.psbt', 'huge.psbt', 'fake.psbt', 'folder.psbt', 'nested.psbt', 'link.psbt']))
ck('each file has a size and date', all(isinstance(f['size'], int) and isinstance(f['mtime'], int) for f in st['files']))

print('2. Reading a file')
r = req({'action': 'read', 'name': 'send-to-mom.psbt'})
ck('read returns the exact bytes', r.get('ok') and base64.b64decode(r['b64']) == PSBT and r['request_id'] == '0123456789abcdef', r)
ck('the request file is deleted once read', r['_req_left'] is False)
ck('a base64 .txn is returned as written (the app decodes it)', base64.b64decode(req({'action': 'read', 'name': 'coldcard.txn'})['b64']) == base64.b64encode(PSBT))
for bad in ['../outside.psbt', 'link.psbt', 'notes.txt', 'sub/nested.psbt', 'missing.psbt', '']:
    r = req({'action': 'read', 'name': bad})
    ck('refused: %r' % bad, r.get('ok') is False and 'b64' not in r, r)

print('3. Saving the signed transaction')
b64 = base64.b64encode(SIGNED).decode()
r = req({'action': 'write', 'name': 'send-to-mom.psbt', 'psbt_b64': b64})
ck('saved as NAME-signed.psbt', r.get('ok') and r.get('name') == 'send-to-mom-signed.psbt', r)
with open(os.path.join(DRIVE, 'send-to-mom-signed.psbt'), 'rb') as f:
    ck('its bytes are the signed transaction', f.read() == SIGNED)
ck('the original is untouched', open(os.path.join(DRIVE, 'send-to-mom.psbt'), 'rb').read() == PSBT)
r = req({'action': 'write', 'name': 'send-to-mom.psbt', 'psbt_b64': b64})
ck('saving again never replaces: NAME-signed-2.psbt', r.get('name') == 'send-to-mom-signed-2.psbt', r)
r = req({'action': 'write', 'name': 'send-to-mom-signed.psbt', 'psbt_b64': b64})
ck('signing a signed file again: no "-signed-signed"', r.get('name') == 'send-to-mom-signed-3.psbt', r)
r = req({'action': 'write', 'name': '', 'psbt_b64': b64})
ck('no original name (came by QR code): transaction-signed.psbt', r.get('name') == 'transaction-signed.psbt', r)
r = req({'action': 'write', 'name': '../../etc/x;rm.psbt', 'psbt_b64': b64})
ck('odd characters in the name are dropped; never outside the drive', r.get('name') == 'xrm-signed.psbt' and os.path.exists(os.path.join(DRIVE, 'xrm-signed.psbt')), r)
for bad, why in [({'psbt_b64': base64.b64encode(b'hello').decode()}, 'not a PSBT'), ({'psbt_b64': '%%%'}, 'not base64'), ({}, 'nothing')]:
    r = req(dict({'action': 'write', 'name': 'x.psbt'}, **bad))
    ck('refused to save: %s' % why, r.get('ok') is False, r)

print('4. Requests')
r = req({'action': 'format'})
ck('unknown action refused', r.get('ok') is False)
with open(REQ, 'w') as f:
    f.write('not json')
run('request', REQ, RESULT)
ck('bad request answered, never crashes', json.load(open(RESULT)).get('ok') is False and not os.path.exists(REQ))

print('5. Which drive (from lsblk)')
def pick(tree):
    p = os.path.join(root, 'lsblk.json')
    with open(p, 'w') as f:
        json.dump({'blockdevices': tree}, f)
    env = dict(os.environ, SAFEKEEP_FLASH_LSBLK=p)
    code = 'import importlib.util,sys,json;s=importlib.util.spec_from_file_location("h",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(json.dumps(m.candidates()))'
    r = subprocess.run([sys.executable, '-I', '-c', code, HELPER], capture_output=True, text=True, env=env)
    return json.loads(r.stdout) if r.returncode == 0 else r.stderr

SAFEKEEP = {'name': 'sda', 'path': '/dev/sda', 'type': 'disk', 'tran': 'usb', 'children': [
    {'name': 'sda2', 'path': '/dev/sda2', 'type': 'part', 'fstype': 'vfat', 'label': 'SK-EFI', 'mountpoints': [None]},
    {'name': 'sda3', 'path': '/dev/sda3', 'type': 'part', 'fstype': 'ext4', 'label': 'safekeep-os', 'mountpoints': ['/cdrom']},
    {'name': 'sda4', 'path': '/dev/sda4', 'type': 'part', 'fstype': 'ext4', 'label': 'safekeep-data', 'mountpoints': [None]},
    {'name': 'sda5', 'path': '/dev/sda5', 'type': 'part', 'fstype': 'exfat', 'label': 'TRANSFER', 'mountpoints': ['/media/safekeep-transfer']}]}
SPARE = json.loads(json.dumps(SAFEKEEP).replace('sda', 'sdc').replace('"/cdrom"', 'null').replace('"/media/safekeep-transfer"', 'null'))
STICK = {'name': 'sdb', 'path': '/dev/sdb', 'type': 'disk', 'tran': 'usb', 'children': [
    {'name': 'sdb1', 'path': '/dev/sdb1', 'type': 'part', 'fstype': 'exfat', 'label': 'MYDRIVE', 'mountpoints': [None]}]}
BARE = {'name': 'sdd', 'path': '/dev/sdd', 'type': 'disk', 'tran': 'usb', 'fstype': 'vfat', 'label': 'BARE', 'mountpoints': [None]}
NTFS = {'name': 'sde', 'path': '/dev/sde', 'type': 'disk', 'tran': 'usb', 'children': [
    {'name': 'sde1', 'path': '/dev/sde1', 'type': 'part', 'fstype': 'ntfs', 'label': 'WIN', 'mountpoints': [None]}]}
LUKS = {'name': 'sdf', 'path': '/dev/sdf', 'type': 'disk', 'tran': 'usb', 'children': [
    {'name': 'sdf1', 'path': '/dev/sdf1', 'type': 'part', 'fstype': 'vfat', 'label': 'BOOT', 'mountpoints': [None]},
    {'name': 'sdf2', 'path': '/dev/sdf2', 'type': 'part', 'fstype': 'crypto_LUKS', 'mountpoints': [None]}]}
SATA = {'name': 'nvme0n1', 'path': '/dev/nvme0n1', 'type': 'disk', 'tran': 'nvme', 'children': [
    {'name': 'nvme0n1p1', 'path': '/dev/nvme0n1p1', 'type': 'part', 'fstype': 'vfat', 'label': 'EFI', 'mountpoints': [None]}]}
ck('the running SafeKeep drive is never chosen', pick([SAFEKEEP]) == [], pick([SAFEKEEP]))
ck('nor a spare SafeKeep drive', pick([SPARE]) == [])
ck('a plain exFAT flash drive is', pick([SAFEKEEP, STICK]) == [['/dev/sdb1', 'exfat', 'MYDRIVE']], pick([SAFEKEEP, STICK]))
ck('a drive with no partition table (FAT32 on the whole disk) is', pick([BARE]) == [['/dev/sdd', 'vfat', 'BARE']])
ck('NTFS is not (only FAT32 and exFAT)', pick([NTFS]) == [])
ck('a drive with a LUKS partition is not', pick([LUKS]) == [])
ck('the computer\'s own disks are not (USB only)', pick([SATA]) == [])
ck('two plain drives: both found, the first used', [c[0] for c in pick([STICK, BARE])] == ['/dev/sdb1', '/dev/sdd'])
MAC = {'name': 'sdg', 'path': '/dev/sdg', 'type': 'disk', 'tran': 'usb', 'children': [
    {'name': 'sdg1', 'path': '/dev/sdg1', 'type': 'part', 'fstype': 'vfat', 'label': 'EFI', 'parttype': 'c12a7328-f81f-11d2-ba4b-00a0c93ec93b', 'size': 209715200, 'mountpoints': [None]},
    {'name': 'sdg2', 'path': '/dev/sdg2', 'type': 'part', 'fstype': 'exfat', 'label': 'Sneaker', 'parttype': 'ebd0a0a2-b9e5-4433-87c0-68b6b72699c7', 'size': 31000000000, 'mountpoints': [None]}]}
ck('a Mac-formatted ExFAT drive: its exFAT partition, never the hidden EFI one', pick([MAC]) == [['/dev/sdg2', 'exfat', 'Sneaker']], pick([MAC]))
APFS = {'name': 'sdh', 'path': '/dev/sdh', 'type': 'disk', 'tran': 'usb', 'children': [
    {'name': 'sdh1', 'path': '/dev/sdh1', 'type': 'part', 'fstype': 'vfat', 'label': 'EFI', 'parttype': 'c12a7328-f81f-11d2-ba4b-00a0c93ec93b', 'size': 209715200, 'mountpoints': [None]},
    {'name': 'sdh2', 'path': '/dev/sdh2', 'type': 'part', 'fstype': 'apfs', 'label': None, 'size': 31000000000, 'mountpoints': [None]}]}
ck('an APFS drive is not used (not even its EFI partition)', pick([APFS]) == [], pick([APFS]))
def report(tree):
    p = os.path.join(root, 'lsblk.json')
    with open(p, 'w') as f:
        json.dump({'blockdevices': tree}, f)
    env = dict(os.environ, SAFEKEEP_FLASH_LSBLK=p)
    code = 'import importlib.util,sys,json;s=importlib.util.spec_from_file_location("h",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);r={};m.candidates(report=r);print(json.dumps(r))'
    return json.loads(subprocess.run([sys.executable, '-I', '-c', code, HELPER], capture_output=True, text=True, env=env).stdout)
ck('and the reason is reported: apfs', report([SAFEKEEP, APFS]) == {'unusable': 'apfs'}, report([SAFEKEEP, APFS]))
ck('nothing reported for the SafeKeep drive itself', report([SAFEKEEP]) == {})

print('6. Unplugged')
shutil.rmtree(DRIVE)
st = scan()
ck('no drive: not present', st == {'present': False}, st)
r = req({'action': 'write', 'name': 'x.psbt', 'psbt_b64': b64})
ck('saving with no drive: a clear error', r.get('ok') is False and 'No flash drive' in r.get('error', ''), r)

shutil.rmtree(root)
print('\ntest-flash-drive: %d passed, %d failed' % (passed, failed))
sys.exit(1 if failed else 0)
