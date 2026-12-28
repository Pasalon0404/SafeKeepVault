"""
Tests for safekeep-drive-watch.py: pulling out the SafeKeep drive turns the computer off.

    PYTHONDONTWRITEBYTECODE=1 python3 usbbootdrive/tests/test-drive-watch.py

Nothing here can turn this computer off: ready(), which holds the real
power-off, is read as text and never called. The power-off itself was tried in
a virtual computer (pull, pull while writing, another drive, a stuck
power-off) and has to be tried on real ones.
"""
import importlib.util
import os
import subprocess
import sys
import tempfile
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
OS_DIR = os.path.join(HERE, '..')
HELPER = os.path.join(OS_DIR, 'safekeep-drive-watch.py')
spec = importlib.util.spec_from_file_location('drive_watch', HELPER)
w = importlib.util.module_from_spec(spec)
spec.loader.exec_module(w)
passed = failed = 0


def ck(name, ok, detail=''):
    global passed, failed
    if ok:
        passed += 1
        print('  [PASS] ' + name)
    else:
        failed += 1
        print('  [FAIL] ' + name + ('  → ' + str(detail)[:400] if detail else ''))


def read(name):
    with open(os.path.join(OS_DIR, name), encoding='utf-8') as f:
        return f.read()


print('1. Which drive')
INFO = (b'22 1 0:20 / / rw - overlay overlay rw\n'
        b'30 22 8:19 / /cdrom ro,noatime - ext4 /dev/sdb3 ro\n'
        b'31 22 8:33 / /cdrom/other rw - vfat /dev/sdc1 rw\n')
ck('the drive mounted at /cdrom', w.device_of(INFO) == b'8:19', w.device_of(INFO))
ck('none when nothing is mounted there', w.device_of(b'22 1 0:20 / / rw - overlay overlay rw\n') is None)

tmp = os.path.realpath(tempfile.mkdtemp(prefix='drive-watch-')).encode()
USB = b'/devices/pci0000:00/0000:00:14.0/usb2/2-1'
DISK = USB + b'/2-1:1.0/host0/target0:0:0/0:0:0:0/block/sdb'
os.makedirs(tmp + DISK + b'/sdb3')
open(tmp + DISK + b'/sdb3/partition', 'w').close()
os.makedirs(tmp + b'/dev/block')
os.symlink(tmp + DISK + b'/sdb3', tmp + b'/dev/block/8:19')
os.symlink(tmp + DISK, tmp + b'/dev/block/8:16')
ck('its partition leads to the whole drive', w.disk_path(b'8:19', tmp) == DISK, w.disk_path(b'8:19', tmp))
ck('… as does the drive itself', w.disk_path(b'8:16', tmp) == DISK)
ck('an unknown number finds nothing', w.disk_path(b'9:9', tmp) is None)

print('2. Which messages')


def msg(action, path, *more):
    return b'\0'.join([action + b'@' + path, b'ACTION=' + action, b'DEVPATH=' + path, *more, b''])


for name, m, want in [
    ('the drive removed', msg(b'remove', DISK), True),
    ('its USB device removed', msg(b'remove', USB), True),
    ('the hub it is plugged into removed', msg(b'remove', b'/devices/pci0000:00/0000:00:14.0/usb2'), True),
    ('one of its partitions removed (partition table read again)', msg(b'remove', DISK + b'/sdb3'), False),
    ('another drive removed', msg(b'remove', DISK.replace(b'2-1', b'2-2').replace(b'sdb', b'sdc')), False),
    ('a port whose number starts the same (2-10)', msg(b'remove', b'/devices/pci0000:00/0000:00:14.0/usb2/2-10'), False),
    ('the drive added', msg(b'add', DISK), False),
    ('the drive changed', msg(b'change', DISK), False),
    ('a removal made up by a program', msg(b'remove', DISK, b'SYNTH_UUID=0'), False),
    ('an empty message', b'', False),
    ('a message without a path', b'remove@\0', False),
]:
    ck(('counts: ' if want else 'ignored: ') + name, w.is_removal(m, DISK) is want)


print('3. Waiting')


class Sock:
    """Messages through a pipe, so select() works; sender 0 is the kernel."""

    def __init__(self):
        self.r, self.w = os.pipe()
        self.q = []

    def fileno(self):
        return self.r

    def put(self, m, sender=0):
        self.q.append((m, sender))
        os.write(self.w, b'x')

    def recvfrom(self, _n):
        os.read(self.r, 1)
        m, sender = self.q.pop(0)
        if m is None:
            raise OSError(105, 'No buffer space available')
        return m, (sender, 1)


def waiting(sock):
    t = threading.Thread(target=w.wait_for_removal, args=(sock, DISK, tmp), daemon=True)
    t.start()
    return t


s = Sock()
t = waiting(s)
s.put(msg(b'remove', DISK + b'/sdb3'))
s.put(msg(b'remove', DISK), sender=4321)
s.put(None)
t.join(0.4)
ck('goes on waiting: a partition, a message not from the kernel, lost messages', t.is_alive())
s.put(msg(b'remove', DISK))
t.join(0.4)
ck('returns at once when the drive is removed', not t.is_alive())
t = waiting(Sock())
os.rename(tmp + USB, tmp + b'/gone')
t.join(2.5)
ck('… and within about a second if the message was lost', not t.is_alive())

print('4. The power-off')
src = read('safekeep-drive-watch.py')
ck('asks the kernel to power off, not a program', 'LINUX_REBOOT_CMD_POWER_OFF = 0x4321FEDC' in src
   and 'subprocess' not in src and 'os.system' not in src and 'os.exec' not in src)
ck('locks itself in memory before it starts watching', src.index('off = ready()') < src.index('    wait_for_removal(sock, disk)\n    off()')
   and 'mlockall(MCL_CURRENT_FUTURE)' in src)
r = subprocess.run([sys.executable, '-c', 'import runpy,builtins,io,sys\n'
                    'real=open\n'
                    'builtins.open=lambda p,*a,**k: io.BytesIO(b"22 1 0:20 / / rw - overlay overlay rw\\n") if p=="/proc/self/mountinfo" else real(p,*a,**k)\n'
                    'runpy.run_path(sys.argv[1], run_name="__main__")', HELPER], capture_output=True, text=True, timeout=20)
ck('not started from a drive: says so and ends', r.returncode == 0 and 'not watching' in r.stdout, r)

print('5. Installed and started')
unit = read('safekeep-drive-watch.service')
ck('starts before the vault can be unlocked', 'Before=safekeep-session.service' in unit and 'WantedBy=sysinit.target' in unit)
ck('may lock memory, and is the last to go when memory runs out', 'LimitMEMLOCK=infinity' in unit and 'OOMScoreAdjust=-1000' in unit)
for f in ('build.sh', 'quick-update.sh'):
    b = read(f)
    ck(f + ' installs it and turns it on', all(x in b for x in (
        'install -m 755 safekeep-drive-watch.py "$CHROOT_DIR/usr/local/lib/safekeep/safekeep-drive-watch.py"',
        'install -m 644 safekeep-drive-watch.service "$CHROOT_DIR/etc/systemd/system/safekeep-drive-watch.service"',
        'sysinit.target.wants/safekeep-drive-watch.service"')))

print('\n%d passed, %d failed' % (passed, failed))
sys.exit(1 if failed else 0)
