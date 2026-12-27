#!/usr/bin/env python3
"""
Deleting a note or saved passphrase: _skb_removals in safekeep-boot.sh (the
SKREMOVE_PY block, run exactly as written there), and the File Router's rules
for names that start with "master-seed".

    python3 usbbootdrive/tests/test-vault-removals.py

test-backup-roundtrip.mjs runs the same through the app.
"""
import json, os, re, shutil, signal, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
BOOT = open(os.path.join(HERE, '..', 'safekeep-boot.sh'), encoding='utf-8').read()
CODE = re.search(r"<<'SKREMOVE_PY'\n(.*?)\nSKREMOVE_PY\n", BOOT, re.S).group(1)
passed = failed = 0
def ck(name, cond, extra=''):
    global passed, failed
    if cond: passed += 1
    else: failed += 1
    print('  [%s] %s%s' % ('PASS' if cond else 'FAIL', name, ('  -> ' + str(extra)[:400]) if (extra and not cond) else ''))

root = tempfile.mkdtemp(prefix='removals-')
V = os.path.join(root, 'vault')
def p(*a): return os.path.join(V, *a)
def write(path, text='x', age=0):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, 'w').write(text)
    t = time.time() - age
    os.utime(path, (t, t))
def ask(req, name='SKREMOVE-0123456789abcdef.skrm', age=0):
    write(p('seeds', name), req if isinstance(req, str) else json.dumps(req), age)
    return subprocess.run([sys.executable, '-I', '-', p('seeds'), V], input=CODE, capture_output=True, text=True)
def there(*a): return os.path.lexists(p(*a))

try:
    for f in ('trip.json', 'trip (1).json', 'trip.meta.json', 'trip-2.json', 'other.json'):
        write(p('passphrases', f), age=60)
    write(p('codex', 'trip.html'), age=60)
    write(p('seeds', 'trip.json'), age=60)
    write(p('seeds', 'master-seed.json'), 'seed', age=60)
    write(p('seeds', 'seed-vault.json'), 'seeds', age=60)
    write(os.path.join(root, 'outside.json'), age=60)

    print('1. A delete removes that entry and nothing else')
    r = ask({'kind': 'passphrase', 'slug': 'trip'})
    ck('one request done, and removed', r.stdout.strip() == '1' and not there('seeds', 'SKREMOVE-0123456789abcdef.skrm'), r.stdout + r.stderr)
    ck('all its files are gone, also an older copy waiting in seeds/', not any(there(*f) for f in
       [('passphrases', 'trip.json'), ('passphrases', 'trip (1).json'), ('passphrases', 'trip.meta.json'), ('seeds', 'trip.json')]))
    ck('others, and a note with the same name, stay', there('passphrases', 'trip-2.json') and there('passphrases', 'other.json') and there('codex', 'trip.html'))
    write(p('seeds', 'trip.html'), 'saved again')
    ask({'kind': 'note', 'slug': 'trip'}, age=30)
    ck('a note saved again after the delete stays', there('seeds', 'trip.html') and not there('codex', 'trip.html'))

    print('2. Bad requests change nothing')
    before = sorted(os.listdir(p('passphrases'))) + sorted(os.listdir(p('codex')))
    for name, req in {'a path': {'kind': 'passphrase', 'slug': '../../outside'}, 'an empty name': {'kind': 'passphrase', 'slug': ''},
                      'a pattern': {'kind': 'passphrase', 'slug': '.*'}, 'a hidden name': {'kind': 'note', 'slug': '.codex-index'},
                      'an unknown kind': {'kind': 'seeds', 'slug': 'other'}, 'a kind that is a list': {'kind': [], 'slug': 'other'},
                      'a name that is a number': {'kind': 'note', 'slug': 5}, 'not an object': [1], 'not JSON': 'nope',
                      'too large': '{"kind": "passphrase", "slug": "other"' + ' ' * 1024 + '}'}.items():
        r = ask(req)
        ck(name + ': refused, request removed', r.returncode == 0 and r.stdout.strip() == '0' and not there('seeds', 'SKREMOVE-0123456789abcdef.skrm')
           and sorted(os.listdir(p('passphrases'))) + sorted(os.listdir(p('codex'))) == before, r.stdout + r.stderr)
    ck('nothing outside the vault was touched', os.path.exists(os.path.join(root, 'outside.json')))
    for s in ('master-seed', 'seed-vault'):
        ask({'kind': 'passphrase', 'slug': s})
    ck('the seeds can\'t be deleted this way', there('seeds', 'master-seed.json') and there('seeds', 'seed-vault.json'))
    os.symlink(os.path.join(root, 'outside.json'), p('seeds', 'SKREMOVE-00000000000000aa.skrm'))
    r = subprocess.run([sys.executable, '-I', '-', p('seeds'), V], input=CODE, capture_output=True, text=True)
    ck('a request that is a link is refused and removed', r.stdout.strip() == '0' and not there('seeds', 'SKREMOVE-00000000000000aa.skrm'))

    print('3. Names that start with "master-seed" (the real File Router)')
    shutil.rmtree(V)
    for d in ('seeds', 'twofa'):
        os.makedirs(p(d))
    write(p('seeds', 'master-seed.json'), '{"mnemonic": "x", "passphrase": ""}')
    write(p('seeds', 'master-seed (1).json'), '{"mnemonic": "x", "passphrase": ""}')
    write(p('seeds', 'master-seed-info.html'), '<!--SAFEKEEP_META:{"title":"Master seed info","slug":"master-seed-info"}-->\n')
    write(p('seeds', 'master-seed-2.json'), '{"slug": "master-seed-2", "passphrase": "x"}')
    write(p('seeds', 'arrow.html'), '<!--SAFEKEEP_META:{"title":"Old wallet --> new wallet","slug":"arrow","updatedAt":"2026"}-->\nhi')
    write(p('codex', 'legacy.html'), 'hi')
    write(p('codex', 'legacy.meta.json'), '{"title": "Legacy", "slug": "legacy"}')
    write(p('codex', 'cut.html'), '<!--SAFEKEEP_META:{"title":"Cut o')
    write(p('passphrases', 'damaged.json'), '{"slug": "dam')
    w = os.path.join(root, 'w.sh')
    write(w, 'VAULT_MOUNT=%s\nSEED_DIR=$VAULT_MOUNT/seeds\n_skb_removals() { echo 0; }\n' % V
          + BOOT[BOOT.index('    _skb_write_indexes() {'):BOOT.index('    if [ "$EPHEMERAL_MODE" != "1" ]; then\n        _skb_removals')]
          + BOOT[BOOT.index('    CODEX_DIR="$VAULT_MOUNT/codex"'):BOOT.index('    CODEX_WATCHER_PID=$!')] + '\nwait\n')
    proc = subprocess.Popen(['bash', w], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    for _ in range(40):
        time.sleep(0.25)
        if there('passphrases', '.passphrase-index.json') and there('passphrases', 'master-seed-2.json'): break
    os.killpg(proc.pid, signal.SIGTERM); proc.wait()
    ck('a note and a passphrase stuck in seeds/ are filed', there('codex', 'master-seed-info.html') and there('passphrases', 'master-seed-2.json'))
    notes = {n['slug']: n['title'] for n in json.load(open(p('codex', '.codex-index.json')))}
    ck('a title holding "-->" keeps its name and hides no other note', notes == {'arrow': 'Old wallet --> new wallet', 'legacy': 'Legacy',
       'cut': 'cut', 'master-seed-info': 'Master seed info'}, str(notes))
    ck('a damaged passphrase file hides no other passphrase', [x['slug'] for x in json.load(open(p('passphrases', '.passphrase-index.json')))] == ['master-seed-2'])
    ck('the master seed itself is never moved', there('seeds', 'master-seed.json') and there('seeds', 'master-seed (1).json'))
finally:
    shutil.rmtree(root, ignore_errors=True)
print('\ntest-vault-removals: %d passed, %d failed' % (passed, failed))
sys.exit(1 if failed else 0)
