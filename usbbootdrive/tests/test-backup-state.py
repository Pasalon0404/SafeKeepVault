"""
Tests for safekeep-backup-state.py: what changed in the vault since the
last backup.

    PYTHONDONTWRITEBYTECODE=1 python3 usbbootdrive/tests/test-backup-state.py
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
HELPER = os.path.join(HERE, '..', 'safekeep-backup-state.py')

passed = failed = 0


def ck(name, ok, detail=''):
    global passed, failed
    if ok:
        passed += 1
        print('  [PASS] ' + name)
    else:
        failed += 1
        print('  [FAIL] ' + name + ('  → ' + str(detail)[:400] if detail else ''))


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w') as f:
        f.write(text)


def run(*args):
    r = subprocess.run([sys.executable, '-I', HELPER] + list(args), capture_output=True, text=True)
    return r


def compare():
    r = run('compare', V)
    try:
        return json.loads(r.stdout)
    except ValueError:
        return {'error': r.stdout + r.stderr}


def bump(path):
    """Make sure a rewrite gets a later change time than the snapshot saw."""
    t = time.time() + 5
    os.utime(path, (t, t))


root = tempfile.mkdtemp(prefix='backup-state-')
V = os.path.join(root, 'vault')
write(os.path.join(V, 'codex', 'letter.html'), '<p>hi</p>')
write(os.path.join(V, 'codex', 'letter.meta.json'), '{"title": "Letter"}')
write(os.path.join(V, 'codex', 'plan.html'), '<p>plan</p>')
write(os.path.join(V, 'codex', 'plan.meta.json'), '{"title": "Plan"}')
write(os.path.join(V, 'codex', '.codex-index.json'), '[]')
write(os.path.join(V, 'passphrases', 'p1.json'), '{"passphrase": "a"}')
write(os.path.join(V, 'passphrases', 'p2.json'), '{"passphrase": "b"}')
write(os.path.join(V, 'twofa', '2fa-backup.json'), '{"codes": []}')
write(os.path.join(V, 'settings', 'saved-wallets.json'), '{"wallets": []}')
write(os.path.join(V, 'seeds', 'master-seed.json'), '{"mnemonic": "abandon"}')
write(os.path.join(V, 'seeds', 'POWER_ACTION.txt'), 'lock')

print('1. Before any record')
c = compare()
ck('no record yet: not tracked', c == {'tracked': False}, c)

print('2. Right after a backup (codex, cipher, twofa, settings; no seed, no documents yet)')
r = run('snapshot', V, 'codex', 'cipher', 'twofa', 'settings')
ck('snapshot runs', r.returncode == 0, r.stderr)
state = json.load(open(os.path.join(V, '.last-backup-state.json')))
ck('the record holds sizes, times and hashes, not contents',
   'letter.html' in state['items']['codex'] and len(state['items']['codex']['letter.html'][2]) == 64
   and '<p>hi</p>' not in open(os.path.join(V, '.last-backup-state.json')).read())
ck('the record is private (0600)', (os.stat(os.path.join(V, '.last-backup-state.json')).st_mode & 0o777) == 0o600)
c = compare()
ck('no changes', c == {'tracked': True, 'changed': False, 'items': {}}, c)
ck('the seed left out of the backup is not flagged', 'seed' not in c['items'])

print('3. Changes')
write(os.path.join(V, 'seeds', 'RELIQUARY_TRIGGER.json'), '{}')
write(os.path.join(V, 'seeds', 'POWER_ACTION.txt'), 'reboot')
ck('requests in seeds/ are not changes', compare()['changed'] is False)
write(os.path.join(V, 'settings', 'signature-history.json'), '{"version": 1, "sigs": []}')
ck('the PSBT Signer\'s signature history is not a change', compare()['changed'] is False)

p = os.path.join(V, 'passphrases', 'p1.json')
write(p, '{"passphrase": "a"}')
bump(p)
ck('a file rewritten with the same content is not a change', compare()['changed'] is False)

write(os.path.join(V, 'codex', 'new.html'), '<p>new</p>')
write(os.path.join(V, 'codex', 'new.meta.json'), '{"title": "New"}')
p = os.path.join(V, 'codex', 'letter.html')
write(p, '<p>hi again</p>')
bump(p)
os.remove(os.path.join(V, 'codex', 'plan.html'))
os.remove(os.path.join(V, 'codex', 'plan.meta.json'))
c = compare()
ck('notes: 1 new, 1 edited, 1 deleted (a note and its .meta.json count once)',
   c['items'].get('codex') == {'added': 1, 'edited': 1, 'removed': 1}, c)

os.remove(os.path.join(V, 'passphrases', 'p2.json'))
p = os.path.join(V, 'twofa', '2fa-backup.json')
write(p, '{"codes": [1]}')
bump(p)
p = os.path.join(V, 'settings', 'saved-wallets.json')
write(p, '{"wallets": [{"name": "x"}]}')
bump(p)
c = compare()
ck('a deleted passphrase', c['items'].get('cipher') == {'added': 0, 'edited': 0, 'removed': 1}, c)
ck('2FA and settings changes', c['items'].get('twofa') == {'added': 0, 'edited': 1, 'removed': 0}
   and c['items'].get('settings') == {'added': 0, 'edited': 1, 'removed': 0}, c)
ck('changed is true', c['changed'] is True)

write(os.path.join(V, 'documents', '0123456789abcdef.pdf'), '%PDF')
write(os.path.join(V, 'documents', '0123456789abcdef.meta.json'), '{}')
c = compare()
ck('documents added since, not in the last backup', c['items'].get('documents') == {'notInBackup': True}, c)

print('4. Hidden files and the changes file')
run('snapshot', V, 'codex', 'cipher', 'twofa', 'settings', 'documents', 'seed')
p = os.path.join(V, 'codex', '.codex-index.json')
write(p, '[1]')
bump(p)
c = compare()
ck('only an index changed: "changed" with no count', c['items'] == {'codex': {'other': True}}, c)
out = os.path.join(V, '.backup-changes.json')
m1 = os.stat(out).st_mtime_ns
time.sleep(0.05)
compare()
ck('the changes file is only rewritten when the answer changes', os.stat(out).st_mtime_ns == m1)
ck('the app reads what compare printed', json.load(open(out)) == c)
p = os.path.join(V, 'seeds', 'master-seed.json')
write(p, '{"mnemonic": "zoo"}')
bump(p)
ck('a changed seed is a change when the seed was backed up', compare()['items'].get('seed') == {'added': 0, 'edited': 1, 'removed': 0})

print('5. Links are not followed')
outside = os.path.join(root, 'outside')
write(os.path.join(outside, 'secret.txt'), 'x')
os.symlink(outside, os.path.join(V, 'codex', 'escape'))
os.makedirs(os.path.join(V, 'seeds'), exist_ok=True)
SVF = os.path.join(V, 'seeds', 'seed-vault.json')
run('snapshot', V, 'seed')
open(SVF, 'w').write('{"seeds": [1]}')
ck('a seed added to the Seed Vault is a change', compare()['items'].get('seed') == {'added': 1, 'edited': 0, 'removed': 0}, compare())
run('snapshot', V, 'seed')
ck('no change right after a backup with it', 'seed' not in compare()['items'])
open(SVF, 'w').write('{"seeds": [1, 2]}')
ck('a changed Seed Vault is a change', compare()['items'].get('seed') == {'added': 0, 'edited': 1, 'removed': 0})
run('snapshot', V, 'seed-only')
open(SVF, 'w').write('{"seeds": [1, 2, 3]}')
ck('not after a backup of the master seed only', 'seed' not in compare()['items'])
run('snapshot', V, 'codex')
state = json.load(open(os.path.join(V, '.last-backup-state.json')))
ck('a linked folder in the vault is not walked', not any('secret' in k for k in state['items']['codex']), list(state['items']['codex']))

shutil.rmtree(root)
print('\ntest-backup-state: %d passed, %d failed' % (passed, failed))
sys.exit(1 if failed else 0)
