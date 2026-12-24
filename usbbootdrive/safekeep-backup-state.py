#!/usr/bin/env python3
"""
safekeep-backup-state — what has changed in the vault since the last backup.

    safekeep-backup-state.py snapshot VAULT ITEM...
    safekeep-backup-state.py compare VAULT

Run as root by safekeep-boot.sh (normal boots only; a Temporary Session has
no vault).

snapshot  After an Encrypted Backup succeeds: records a fingerprint of each
          backed-up item (ITEM is a backup key: codex, cipher, twofa,
          settings, documents, seed) in VAULT/.last-backup-state.json. For
          each file: its path within the item, size, change time and
          SHA-256. File contents are never copied.
compare   At unlock and every few seconds after: compares the vault with
          that record and writes VAULT/.backup-changes.json for the app's
          dashboard (only when the answer changes):
            {"tracked": true, "changed": true,
             "items": {"codex": {"added": 1, "edited": 2, "removed": 0},
                       "documents": {"notInBackup": true}, ...}}
          "tracked": false when there is no record yet (backups made before
          this existed). A file whose size and change time match the record
          is taken as unchanged; otherwise its SHA-256 decides, so a file
          rewritten with the same content isn't a change.

Both files are in the vault's top folder, which is never backed up or
restored. Counting is by entry: a note is NAME.html plus NAME.meta.json, a
document ID.ext plus ID.meta.json, so files are grouped by the part of the
name before the first dot. Hidden files (indexes) count only as "changed"
when nothing else did. In seeds/ only master-seed.json and seed-vault.json
are seeds; the rest of that folder is the app's requests. A backup of the
master seed only is recorded with "seed-only": the Seed Vault was left out
on purpose, so its changes aren't reported.
"""
import hashlib
import json
import os
import stat
import sys

ITEMS = {
    'codex': 'codex',
    'cipher': 'passphrases',
    'twofa': 'twofa',
    'settings': 'settings',
    'documents': 'documents',
    'seed': 'seeds',
}
STATE = '.last-backup-state.json'
CHANGES = '.backup-changes.json'
CHUNK = 1024 * 1024


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        while True:
            b = f.read(CHUNK)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def files_of(vault, key):
    """{relative path: (size, mtime_ns, full path)} of the item's regular files."""
    top = os.path.join(vault, ITEMS[key])
    out = {}
    if key == 'seed':
        for n in ('master-seed.json', 'seed-vault.json'):
            p = os.path.join(top, n)
            try:
                st = os.lstat(p)
            except OSError:
                continue
            if stat.S_ISREG(st.st_mode):
                out[n] = (st.st_size, st.st_mtime_ns, p)
        return out
    try:
        if not stat.S_ISDIR(os.lstat(top).st_mode):
            return out
    except OSError:
        return out
    for root, dirs, names in os.walk(top):
        dirs[:] = [d for d in dirs if not os.path.islink(os.path.join(root, d))]
        for n in names:
            if n.endswith('.restoring'):
                continue
            # The PSBT Signer's signature history changes with every
            # transaction loaded; backups carry it, but it isn't worth a
            # "changed since your last backup" (NONCE_CHECK_DESIGN.md).
            if key == 'settings' and root == top and n == 'signature-history.json':
                continue
            p = os.path.join(root, n)
            try:
                st = os.lstat(p)
            except OSError:
                continue
            if stat.S_ISREG(st.st_mode):
                out[os.path.relpath(p, top)] = (st.st_size, st.st_mtime_ns, p)
    return out


def write_json(path, obj):
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(obj, f, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def snapshot(vault, keys):
    state = {'items': {}}
    for key in keys:
        only = key == 'seed-only'
        if only:
            key = 'seed'
        if key not in ITEMS:
            continue
        state['items'][key] = {rel: [size, mtime, sha256(p)]
                               for rel, (size, mtime, p) in files_of(vault, key).items()
                               if not (only and rel == 'seed-vault.json')}
        if key == 'seed':
            state['seedVault'] = not only
    write_json(os.path.join(vault, STATE), state)


def entry(rel):
    """The note/document/passphrase a file belongs to; None for hidden files."""
    base = os.path.basename(rel)
    if base.startswith('.'):
        return None
    return os.path.join(os.path.dirname(rel), base.split('.', 1)[0])


def compare_item(vault, key, recorded, seed_vault=True):
    now = files_of(vault, key)
    if key == 'seed' and not seed_vault:
        now.pop('seed-vault.json', None)
    changed_files = set()
    for rel, (size, mtime, p) in now.items():
        old = recorded.get(rel)
        if old is None:
            changed_files.add(rel)
        elif old[0] == size and old[1] == mtime:
            continue
        else:
            try:
                if sha256(p) != old[2]:
                    changed_files.add(rel)
            except OSError:
                changed_files.add(rel)
    gone = set(recorded) - set(now)
    entries_now = {entry(r) for r in now} - {None}
    entries_then = {entry(r) for r in recorded} - {None}
    touched = {entry(r) for r in changed_files | gone} - {None}
    added = len(entries_now - entries_then)
    removed = len(entries_then - entries_now)
    edited = len((touched & entries_now & entries_then))
    hidden = any(entry(r) is None for r in changed_files | gone)
    result = {}
    if added or edited or removed:
        result = {'added': added, 'edited': edited, 'removed': removed}
    elif hidden:
        result = {'other': True}
    return result


def compare(vault):
    out_path = os.path.join(vault, CHANGES)
    try:
        with open(os.path.join(vault, STATE)) as f:
            state = json.load(f)
        recorded = state['items']
        if not isinstance(recorded, dict):
            raise ValueError
    except (OSError, ValueError, KeyError, TypeError):
        result = {'tracked': False}
    else:
        items = {}
        for key in ITEMS:
            if key in recorded:
                r = compare_item(vault, key, recorded[key] if isinstance(recorded[key], dict) else {},
                                 state.get('seedVault') is True)
                if r:
                    items[key] = r
            elif key != 'seed' and files_of(vault, key):
                # Has content now but wasn't in the last backup. The seed is
                # often left out on purpose (it's kept on paper), so not it.
                items[key] = {'notInBackup': True}
        result = {'tracked': True, 'changed': bool(items), 'items': items}
    try:
        with open(out_path) as f:
            if json.load(f) == result:
                return result
    except (OSError, ValueError):
        pass
    write_json(out_path, result)
    return result


def main():
    if len(sys.argv) >= 3 and sys.argv[1] == 'snapshot':
        snapshot(sys.argv[2], sys.argv[3:])
    elif len(sys.argv) == 3 and sys.argv[1] == 'compare':
        print(json.dumps(compare(sys.argv[2])))
    else:
        print(__doc__.strip().splitlines()[2], file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
