#!/usr/bin/python3
"""
safekeep-drive-watch.py — pulling out the SafeKeep USB flash drive turns the
computer off at once. An emergency exit: grab the drive and go.

Started at boot by safekeep-drive-watch.service. It finds the drive the
system started from (the one mounted at /cdrom), then waits for the kernel to
report that this drive is gone. Other USB devices don't matter to it.

By then nothing more can be read from the drive, so the normal Power Off
(systemd, /usr/sbin/poweroff) can't be relied on. Everything needed here is
therefore loaded and locked in memory beforehand, and the kernel is asked
directly: reboot(2) with POWER_OFF, which waits for no program and saves
nothing. If the computer is still on after FALLBACK_S (a driver that hangs
while shutting down), the kernel is told to restart at once instead: with the
drive gone, SafeKeep can't come back up.

Keep it free of anything that opens a file or starts a program after ready().
"""
import ctypes
import gc
import os
import select
import socket
import sys
import threading

MOUNT = b'/cdrom'
FALLBACK_S = 8
NETLINK_KOBJECT_UEVENT = 15
MCL_CURRENT_FUTURE = 1 | 2
LINUX_REBOOT_CMD_POWER_OFF = 0x4321FEDC


def device_of(mountinfo, mount=MOUNT):
    """'MAJ:MIN' of what is mounted at `mount`, from /proc/self/mountinfo, or None."""
    found = None
    for line in mountinfo.split(b'\n'):
        f = line.split(b' ')
        if len(f) > 4 and f[4] == mount:
            found = f[2]          # the last one is on top
    return found


def disk_path(devnum, sysfs=b'/sys'):
    """The whole disk's kernel path (/devices/…/block/sdb) for a disk or partition number."""
    root = os.path.realpath(sysfs)
    path = os.path.realpath(root + b'/dev/block/' + devnum)
    if os.path.exists(path + b'/partition'):
        path = os.path.dirname(path)
    if not path.startswith(root + b'/devices/') or not os.path.isdir(path):
        return None
    return path[len(root):]


def is_removal(msg, disk):
    """
    Does this kernel message say that `disk`, or something it hangs on (its
    USB device, a hub), was removed? Its partitions don't count: they go and
    come back when a partition table is read again. Nor do messages a program
    made up (`udevadm trigger`), which carry a SYNTH_UUID.
    """
    fields = msg.split(b'\0')
    action, at, path = fields[0].partition(b'@')
    if action != b'remove' or not at or not path:
        return False
    if any(f.startswith(b'SYNTH_UUID=') for f in fields[1:]):
        return False
    return disk == path or disk.startswith(path + b'/')


def wait_for_removal(sock, disk, sysfs=b'/sys'):
    """Return once the drive is gone: told by the kernel, or not in /sys any more."""
    where = sysfs + disk
    while True:
        # Also after each second without news, in case a message was lost.
        if not os.path.exists(where):
            return
        if not select.select([sock], [], [], 1.0)[0]:
            continue
        try:
            msg, sender = sock.recvfrom(16384)
        except OSError:           # too many messages at once: some were dropped
            continue
        if sender[0] == 0 and is_removal(msg, disk):     # 0: from the kernel itself
            return


def ready():
    """Load what turning off needs and lock it all in memory. Returns the function that does it."""
    libc = ctypes.CDLL(None, use_errno=True)
    reboot = libc.reboot
    reboot.argtypes = [ctypes.c_int]
    command = ctypes.c_int(LINUX_REBOOT_CMD_POWER_OFF)
    # Works whatever kernel.sysrq says: that setting is about the keyboard.
    trigger = os.open('/proc/sysrq-trigger', os.O_WRONLY)
    pulled = threading.Event()

    def fallback():
        pulled.wait()
        threading.Event().wait(FALLBACK_S)
        os.write(trigger, b'b')
    threading.Thread(target=fallback, daemon=True).start()

    def off():
        pulled.set()
        reboot(command)           # doesn't return when it works
        threading.Event().wait()  # leave it to the fallback

    if libc.mlockall(MCL_CURRENT_FUTURE) != 0:
        print('drive-watch: could not lock memory: ' + os.strerror(ctypes.get_errno()), flush=True)
    try:
        # Run even when everything else is stuck waiting for the lost drive.
        os.sched_setscheduler(0, os.SCHED_RR, os.sched_param(50))
    except OSError as e:
        print('drive-watch: no priority: ' + str(e.strerror), flush=True)
    gc.disable()
    return off


def main():
    with open('/proc/self/mountinfo', 'rb') as f:
        devnum = device_of(f.read())
    disk = disk_path(devnum) if devnum else None
    if not disk:
        print('drive-watch: SafeKeep was not started from a drive at /cdrom; not watching.', flush=True)
        return 0
    sock = socket.socket(socket.AF_NETLINK, socket.SOCK_DGRAM, NETLINK_KOBJECT_UEVENT)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 1 << 20)
    sock.bind((0, 1))             # group 1: messages straight from the kernel
    off = ready()
    print('drive-watch: watching ' + disk.decode('ascii', 'replace'), flush=True)
    wait_for_removal(sock, disk)
    off()
    return 1


if __name__ == '__main__':
    sys.exit(main())
