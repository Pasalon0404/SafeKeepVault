#!/usr/bin/env python3
"""
Restore, from start to finish: the Restore Watcher in safekeep-boot.sh, run
for real (inspect, then commit) on real .7z backups in temporary folders.

    python3 usbbootdrive/tests/test-restore-watcher.py

  1. a backup with the seed brings back the Seed Vault too, and leaves the
     vault marker (.vault-sentinel.json) this session wrote: without it the
     app refuses every save until the next start;
  2. a backup without the seed still replaces the vault, reports success and
     leaves seeds/ in place (the app's request folder);
  3. a backup can't choose the folder that Restore copies from.
test-restore-copy.py covers what the copy step accepts. Needs 7z.
"""
import json, os, shutil, signal, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
OSDIR = os.path.dirname(HERE)
BOOT = open(os.path.join(OSDIR, 'safekeep-boot.sh'), encoding='utf-8').read()
if not shutil.which('7z'):
    print('  SKIP all cases (install p7zip-full)')
    sys.exit(0)

passed = failed = 0
def ck(name, cond, extra=''):
    global passed, failed
    if cond: passed += 1
    else: failed += 1
    print('  [%s] %s%s' % ('PASS' if cond else 'FAIL', name, ('  -> ' + str(extra)[-600:]) if (extra and not cond) else ''))

def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w') as f:
        f.write(text)

root = tempfile.mkdtemp(prefix='restore-watcher-')
block = BOOT[BOOT.index('    _rlq_name_ok() {'):BOOT.index('    RESTORE_WATCHER_PID=$!')]
SV = '{"version": 1, "seeds": [{"name": "Mom"}]}'

class Case:
    """One vault, Transfer Drive and running watcher."""
    def __init__(self, name, backup):
        self.dir = os.path.join(root, name)
        self.vault = os.path.join(self.dir, 'vault')
        self.seeds = os.path.join(self.vault, 'seeds')
        usb, src = os.path.join(self.dir, 'usb'), os.path.join(self.dir, 'src')
        os.makedirs(usb)
        for path, text in backup.items():
            write(os.path.join(src, path), text)
        subprocess.run(['7z', 'a', '-t7z', '-mhe=on', '-ppw', os.path.join(usb, 'b.7z'), '.'],
                       cwd=src, stdout=subprocess.DEVNULL, check=True)
        write(os.path.join(self.seeds, 'master-seed.json'), 'this drive')
        write(os.path.join(self.seeds, 'seed-vault.json'), 'this drive')
        write(os.path.join(self.seeds, '.vault-sentinel.json'), 'this session')
        write(os.path.join(self.seeds, '.transfer-mount-path'), usb)
        write(os.path.join(self.vault, 'codex', 'old.html'), 'this drive')
        write(os.path.join(self.vault, 'documents', '0123456789abcdef.pdf'), 'this drive')
        write(os.path.join(self.dir, 'bin', 'sudo'), '#!/bin/sh\nexec "$@"\n')
        os.chmod(os.path.join(self.dir, 'bin', 'sudo'), 0o755)
        script = os.path.join(self.dir, 'w.sh')
        write(script, 'PATH=%s/bin:$PATH\nVAULT_MOUNT=%s\nSEED_DIR=$VAULT_MOUNT/seeds\nfind_transfer_drive() { echo %s; }\n'
              % (self.dir, self.vault, usb)
              + block.replace('RELIQUARY_TMP="/tmp/reliquary"', 'RELIQUARY_TMP="%s/reliquary"' % self.dir)
                     .replace('/usr/local/lib/safekeep', OSDIR) + '\nwait\n')
        self.log = os.path.join(self.dir, 'log')
        self.proc = subprocess.Popen(['bash', script], stdout=open(self.log, 'w'), stderr=subprocess.STDOUT,
                                     start_new_session=True, env=dict(os.environ, PYTHONDONTWRITEBYTECODE='1'))

    def ask(self, request, result, **fields):
        write(os.path.join(self.seeds, request), json.dumps(dict(fields, filename='b.7z', password='pw')))
        for _ in range(75):
            try:
                return json.load(open(os.path.join(self.seeds, result)))
            except (OSError, ValueError):
                time.sleep(0.2)
        return None

    def restore(self):
        r = self.ask('RESTORE_INSPECT.json', 'RESTORE_INSPECT_RESULT.json')
        write(os.path.join(self.seeds, 'RESTORE_INSPECT_ACK.json'), '{}')
        time.sleep(1.5)
        return r, self.commit()

    def commit(self):
        return self.ask('RESTORE_COMMIT.json', 'RESTORE_COMMIT_RESULT.json', mode='overwrite')

    def read(self, *p):
        try:
            return open(os.path.join(self.vault, *p)).read()
        except OSError:
            return None

cases = []
def case(*a):
    cases.append(Case(*a))
    return cases[-1]

try:
    a = case('with-seed', {'seeds/master-seed.json': 'backup', 'seeds/seed-vault.json': SV,
                           'seeds/.vault-sentinel.json': 'another session', 'codex/n.html': 'backup',
                           'documents/fedcba9876543210.pdf': 'backup'})
    b = case('no-seed', {'codex/n.html': 'backup', 'settings/s.json': '{}'})
    d = case('only-2fa', {'twofa/2fa-backup.json': '{"accounts": [{}, {}]}'})
    c = case('chosen-root', {'codex/n.html': 'backup', '.probe_root': os.path.join(root, 'elsewhere')})
    write(os.path.join(root, 'elsewhere', 'codex', 'planted.html'), 'planted')

    print('1. A backup with the seed')
    ins, com = a.restore()
    log = open(a.log).read()
    ck('unlocks and restores', ins and ins.get('ok') and com == {'ok': True}, log)
    ck('the master seed is the backup\'s', a.read('seeds', 'master-seed.json') == 'backup')
    ck('the Seed Vault is the backup\'s', a.read('seeds', 'seed-vault.json') == SV, log)
    ck('this session\'s vault marker stays, so the app can still save', a.read('seeds', '.vault-sentinel.json') == 'this session', log)
    ck('the Transfer Drive path stays', bool(a.read('seeds', '.transfer-mount-path')))
    ck('the old notes are gone, the backup\'s are there', a.read('codex', 'old.html') is None and a.read('codex', 'n.html') == 'backup')

    ck('documents are replaced the same way', a.read('documents', '0123456789abcdef.pdf') is None
       and a.read('documents', 'fedcba9876543210.pdf') == 'backup')

    print('2. A backup without the seed')
    ins, com = b.restore()
    log = open(b.log).read()
    ck('unlocks and reports success', ins and ins.get('ok') and com == {'ok': True}, log)
    ck('its notes are there', b.read('codex', 'n.html') == 'backup')
    ck('the vault was replaced: the old seed and Seed Vault are gone',
       b.read('seeds', 'master-seed.json') is None and b.read('seeds', 'seed-vault.json') is None)
    ck('seeds/ and the vault marker stay', b.read('seeds', '.vault-sentinel.json') == 'this session', log)

    ins, com = d.restore()
    ck('a backup of 2FA codes alone is counted and restored', ins and ins.get('ok') and ins.get('twofaCount') == 2
       and ins.get('seedVaultCount') == 0 and ins.get('seed') is False and com == {'ok': True}
       and '"accounts"' in (d.read('twofa', '2fa-backup.json') or ''), open(d.log).read())

    print('3. A backup that names a folder to copy from (unpacked again at commit)')
    com = c.commit()
    ck('its own files are restored, not that folder\'s', com == {'ok': True} and c.read('codex', 'n.html') == 'backup'
       and c.read('codex', 'planted.html') is None, open(c.log).read())
finally:
    for x in cases:
        os.killpg(x.proc.pid, signal.SIGTERM)
        x.proc.wait()
    shutil.rmtree(root, ignore_errors=True)

print('\ntest-restore-watcher: %d passed, %d failed' % (passed, failed))
sys.exit(1 if failed else 0)
