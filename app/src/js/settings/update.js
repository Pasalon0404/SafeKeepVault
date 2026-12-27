// ===========================================================================
// SETTINGS → UPDATE SAFEKEEP — check / install a signed update
// ===========================================================================
// The OS side (safekeep-update.py) does every check that matters: the
// maintainer's signature, newer than this version, every file matching the
// signed manifest. This only shows what it found and asks before installing.
let _updFound = null;
let _updBusy = false;

function _updEl(id) { return document.getElementById('settings-update-' + id); }

function _updStatus(text, isError) {
    const el = _updEl('status');
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? 'var(--skb-danger)' : 'var(--skb-text)';
}

function _updCurrentStamp() {
    const el = document.getElementById('dash-version');
    return el ? el.textContent.trim() : '';
}

// The app hash in groups of 8, to compare with the release's SHA256SUMS.
function _updGroups(hex) {
    return (String(hex || '').match(/.{1,8}/g) || []).join(' ');
}

function updSettingsRefresh() {
    if (_updBusy) return;
    const os = window.SafeKeepOS;
    _updFound = null;
    const found = _updEl('found');
    if (found) { found.style.display = 'none'; found.textContent = ''; }
    const install = _updEl('install-btn'), check = _updEl('check-btn');
    if (install) install.style.display = 'none';
    if (!check) return;
    if (!os || typeof os.updateCheck !== 'function' || !os.isBootDrive || !os.isBootDrive()) {
        _updStatus('Updates work when SafeKeep runs from its USB flash drive.', false);
        check.disabled = true;
        return;
    }
    check.disabled = false;
    _updStatus('This SafeKeep: ' + (_updCurrentStamp() || 'unknown version'), false);
}

async function updSettingsCheck() {
    const os = window.SafeKeepOS;
    const check = _updEl('check-btn'), install = _updEl('install-btn'), found = _updEl('found');
    if (!os || typeof os.updateCheck !== 'function' || _updBusy) return;
    _updFound = null;
    install.style.display = 'none';
    found.style.display = 'none'; found.textContent = '';
    check.disabled = true;
    _updStatus('Looking for an update on the Transfer Drive and checking its signature…', false);
    let r;
    try { r = await os.updateCheck(); } finally { check.disabled = false; }
    if (!r || !r.ok) {
        _updStatus((r && r.error) || 'The update check failed.', true);
        return;
    }
    if (r.status === 'none') {
        _updStatus(r.message || 'No update file on the Transfer Drive.', false);
        return;
    }
    const u = r.update;
    _updFound = u;
    _updStatus('This SafeKeep: ' + (r.current || _updCurrentStamp()), false);
    found.textContent = '';
    const rows = [
        ['Update', 'v' + u.version + '  ·  signed by SafeKeep’s maintainer'],
        ['Build', u.build],
        ['App SHA-256', _updGroups(u.app_sha256)],
        ['Size', Math.round(u.bytes / 1048576) + ' MB'],
        ['File', u.file]
    ];
    rows.forEach(function (row) {
        const line = document.createElement('div');
        const k = document.createElement('span');
        k.style.color = 'var(--skb-text-muted)';
        k.textContent = row[0] + ': ';
        const v = document.createElement('span');
        v.textContent = row[1];
        v.style.wordBreak = 'break-all';
        line.appendChild(k); line.appendChild(v);
        found.appendChild(line);
    });
    const note = document.createElement('div');
    note.style.cssText = 'margin-top: 0.5rem; color: var(--skb-text-muted);';
    note.textContent = 'The App SHA-256 should match the boot.html line of that release’s SHA256SUMS on GitHub.';
    found.appendChild(note);
    found.style.display = '';
    install.textContent = 'Install v' + u.version;
    install.style.display = '';
}

async function updSettingsInstall() {
    const os = window.SafeKeepOS;
    if (!_updFound || !os || typeof os.updateInstall !== 'function' || _updBusy) return;
    const u = _updFound;
    const check = _updEl('check-btn'), install = _updEl('install-btn'), restart = _updEl('restart-btn');
    const progress = _updEl('progress'), bar = _updEl('bar');
    _updBusy = true;
    check.disabled = true; install.disabled = true;
    progress.style.display = ''; bar.style.width = '0%';
    _updStatus('Installing v' + u.version + '… You can keep the screen open; this takes a few minutes.', false);
    let r;
    try {
        r = await os.updateInstall(u.file, u.manifest_sha256, function (p) {
            if (window.skbIdleTimers && skbIdleTimers.stayOn) skbIdleTimers.stayOn();
            bar.style.width = Math.max(0, Math.min(100, p.percent || 0)) + '%';
            _updStatus((p.step || 'Installing') + '… ' + (p.percent || 0) + '%', false);
        });
    } finally {
        _updBusy = false;
        check.disabled = false; install.disabled = false;
    }
    if (!r || !r.ok) {
        progress.style.display = 'none';
        const msg = (r && r.error) || 'The update failed.';
        _updStatus(/unchanged/.test(msg) ? msg : msg + ' The SafeKeep you are running is unchanged.', true);
        return;
    }
    bar.style.width = '100%';
    install.style.display = 'none';
    _updEl('found').style.display = 'none';
    _updFound = null;
    _updStatus('Installed ' + r.build + '. Restart to start using it. If anything is wrong afterwards, choose “previous version” in the startup menu.', false);
    restart.style.display = '';
}

// Diagnostics: this session's updater logs (RAM only, gone at power-off):
// the steps it took, and on a failure the step, the error, how the system
// partition was mounted and the kernel's recent messages.
async function updSettingsShowLog() {
    const pre = _updEl('log');
    if (!pre) return;
    if (pre.style.display !== 'none') { pre.style.display = 'none'; return; }
    async function read(url) {
        try { const r = await fetch(url, { cache: 'no-store' }); return r.ok ? await r.text() : null; }
        catch (_) { return null; }
    }
    const boot = await read('file:///tmp/safekeep-boot.log');
    const helper = await read('file:///tmp/safekeep-update.log');
    const tail = (t, n) => t.split('\n').filter(Boolean).slice(-n).join('\n');
    let out = '== Update Watcher (safekeep-boot.log) ==\n';
    out += boot === null ? '(not available here)\n'
        : (tail(boot.split('\n').filter(l => /Update Watcher/.test(l)).join('\n'), 20) || '(no update activity yet)') + '\n';
    out += '\n== Updater (safekeep-update.log) ==\n';
    out += helper === null ? '(no updater messages yet)' : (tail(helper, 150) || '(empty)');
    pre.textContent = out;
    pre.style.display = '';
    pre.scrollTop = pre.scrollHeight;
}

function updSettingsRestart() {
    const os = window.SafeKeepOS;
    if (os && typeof os.restart === 'function') os.restart();
}

