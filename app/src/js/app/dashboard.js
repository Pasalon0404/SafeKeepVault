/* Status badge (redesign 2026-11): one summary of the four security lights.
   Green "Offline · Protected" when all are good; amber "Check security
   status" when any reports ONLINE / COMPROMISED / BREACH. Clicking it shows
   the lights themselves. They keep being updated by their own code. */
var _DASH_STATUS_LABELS = ['status-network-label', 'status-integrity-label', 'status-peripheral-label', 'status-storage-label'];
function dash_updateStatusSummary() {
    var btn = document.getElementById('dash-status-summary');
    var label = document.getElementById('dash-status-summary-label');
    if (!btn || !label) return;
    var bad = _DASH_STATUS_LABELS.some(function (id) {
        var el = document.getElementById(id);
        return el && /ONLINE|COMPROMISED|BREACH/i.test(el.textContent || '');
    });
    btn.classList.toggle('is-warn', bad);
    label.textContent = bad ? 'Check security status' : 'Offline \u00b7 Protected';
}
function dash_toggleStatusDetails(force) {
    var d = document.getElementById('dash-status-details');
    var btn = document.getElementById('dash-status-summary');
    if (!d) return;
    var open = typeof force === 'boolean' ? force : d.hidden;
    d.hidden = !open;
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}
document.addEventListener('DOMContentLoaded', function () {
    var mo = new MutationObserver(dash_updateStatusSummary);
    _DASH_STATUS_LABELS.forEach(function (id) {
        var el = document.getElementById(id);
        if (el) mo.observe(el, { childList: true, characterData: true, subtree: true });
    });
    dash_updateStatusSummary();
    document.addEventListener('click', function (e) {
        if (!e.target.closest || e.target.closest('.dash-status-summary-wrap')) return;
        dash_toggleStatusDetails(false);
    });
});

/* ---- Dashboard redesign (2026-11): wallet card, Health, Saved wallets ----
   Everything here reads state the app already keeps (the fingerprint,
   nickname, word count and passphrase labels on the Dashboard, the backup
   list, the saved wallets); nothing new is stored. */
function _dashv2Text(id) {
    var el = document.getElementById(id);
    return el ? String(el.textContent || '').trim() : '';
}
function dashv2_renderWallet() {
    var fp = _dashv2Text('dash-fingerprint');
    if (!/^[0-9a-fA-F]{8}$/.test(fp)) fp = '';
    var nick = _dashv2Text('dash-vault-fingerprint').replace(/^["\u201c]|["\u201d]$/g, '');
    if (!nick || /^-+$/.test(nick)) nick = fp ? 'Wallet ' + fp.toUpperCase() : 'No seed loaded';
    var words = (_dashv2Text('dash-word-count').match(/\d+/) || [''])[0];
    var ppOn = /passphrase/i.test(_dashv2Text('dash-identity-label'));
    var ghost = document.getElementById('amnesia-ghost-badge');
    var temp = ghost && ghost.style.display !== 'none';
    var set = function (id, t) { var el = document.getElementById(id); if (el && el.textContent !== t) el.textContent = t; };
    // Title = the wallet in use. The three words come from the seed words
    // alone (the same with any passphrase), while the picture and fingerprint
    // come from seed + passphrase; with a passphrase on, the title names the
    // passphrase wallet and the three words are labelled as the seed's.
    var ppName = (ppOn && typeof _activePpName === 'string' && _activePpName) ? _activePpName : '';
    var hasNick = nick && !/^Wallet [0-9A-F]{8}$|^No seed loaded$/i.test(nick);
    // The nickname is three made-up words: in quotes and labelled, so it is
    // never mistaken for recovery words.
    var showNick = !ppOn && hasNick;
    set('dashv2-name', ppOn ? (ppName || 'Passphrase wallet') : (hasNick ? '\u201c' + nick + '\u201d' : nick));
    var nickNote = document.getElementById('dashv2-nick-note');
    if (nickNote) nickNote.hidden = !showNick;
    set('dashv2-fp', fp ? fp.toUpperCase() : '--------');
    set('dashv2-lh-src', fp);
    set('dashv2-words', words ? words + ' words' : '');
    var w = document.getElementById('dashv2-words'); if (w) w.hidden = !words;
    set('dashv2-pp', ppOn ? (hasNick ? 'Seed nickname: \u201c' + nick + '\u201d' : 'Passphrase on') : 'No passphrase');
    var ppChip = document.getElementById('dashv2-pp');
    if (ppChip) ppChip.title = ppOn ? 'A nickname to help you recognize this seed, not part of your recovery words. It comes from the seed words alone, so it stays the same with any passphrase.' : '';
    var fpChip = document.getElementById('dashv2-fp');
    if (fpChip) fpChip.title = ppOn ? 'Fingerprint of this passphrase wallet (seed + passphrase), as your wallet app shows it' : 'Master fingerprint, as your wallet app shows it';
    var svName = (typeof sv_activeName === 'function') ? sv_activeName() : '';
    set('dashv2-eyebrow', temp ? 'Temporary session \u00b7 RAM only' + (showNick ? ' \u00b7 seed nickname' : '') :
        (svName ? 'Seed Vault \u00b7 ' + svName + (ppName ? ' \u00b7 passphrase wallet' : '') :
        (ppName ? 'Passphrase wallet' : (showNick ? 'Your wallet \u00b7 seed nickname' : 'Your wallet'))));
    var dash = document.getElementById('state-dashboard');
    if (dash && ppOn) dash.classList.add('dashv2-pp-open');
    var btn = document.getElementById('dashv2-pp-btn');
    if (btn) {
        var open = dash && dash.classList.contains('dashv2-pp-open');
        btn.textContent = ppOn ? 'Change passphrase' : (open ? 'Hide passphrase' : 'Use a passphrase wallet');
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
}
function dashv2_togglePassphrase() {
    var dash = document.getElementById('state-dashboard');
    if (!dash) return;
    var open = !dash.classList.contains('dashv2-pp-open');
    if (/passphrase/i.test(_dashv2Text('dash-identity-label'))) open = true;
    dash.classList.toggle('dashv2-pp-open', open);
    dashv2_renderWallet();
    if (open) { var inp = document.getElementById('dash-pp-input'); if (inp) inp.focus(); }
}
function _dashv2HealthItem(kind, title, detail, action) {
    return '<div class="dashv2-health-item">' +
        '<span class="dashv2-dot dashv2-dot--' + kind + '" aria-hidden="true"></span>' +
        '<div><b>' + _psbtEscape(title) + '</b>' + (detail ? '<span>' + _psbtEscape(detail) + '</span>' : '') + '</div>' +
        (action || '<span></span>') + '</div>';
}
// Open Device Options at Update SafeKeep.
function dashv2_openUpdate() {
    var d = document.querySelector('details.dash-settings');
    if (d && !d.open) d.open = true;
    var sec = document.getElementById('settings-update-section');
    if (sec) sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
}
// "2 new notes, 1 edited document, 2FA codes changed" from the items of
// SafeKeepOS.loadBackupChanges().
function _dashv2BackupChanges(items) {
    var NOUN = { codex: ['note', 'notes'], cipher: ['passphrase', 'passphrases'], documents: ['document', 'documents'] };
    var WHOLE = { codex: 'notes', cipher: 'passphrases', documents: 'documents', twofa: '2FA codes', settings: 'settings & saved wallets', seed: 'seeds' };
    var parts = [];
    ['codex', 'cipher', 'documents', 'twofa', 'settings', 'seed'].forEach(function (k) {
        var v = items && items[k];
        if (!v) return;
        if (v.notInBackup) { parts.push(WHOLE[k] + ' not in the last backup'); return; }
        var noun = NOUN[k];
        if (!noun || v.other) { parts.push(WHOLE[k] + ' changed'); return; }
        [['added', 'new'], ['edited', 'edited'], ['removed', 'deleted']].forEach(function (p) {
            var n = v[p[0]] || 0;
            if (n) parts.push(n + ' ' + p[1] + ' ' + noun[n === 1 ? 0 : 1]);
        });
    });
    var s = parts.join(', ');
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Something changed';
}
// "Not now" on "Changes since your last backup": pauses the reminder for the
// changes already shown. It comes back by itself when something else changes
// (the signature differs), after 7 days, or after a backup (the last backup's
// date is part of the signature). Settings are left out of the signature:
// saving the pause itself changes the settings file. Kept in the vault's
// saved settings (safekeepBackupPause), so it survives a restart.
var _BACKUP_PAUSE_KEY = 'safekeepBackupPause';
var _BACKUP_PAUSE_MS = 7 * 86400000;
function _dashv2PauseSig(items, lastBackup) {
    var o = {};
    Object.keys(items || {}).sort().forEach(function (k) { if (k !== 'settings') o[k] = items[k]; });
    return String(lastBackup || '') + '|' + JSON.stringify(o);
}
function _dashv2PauseActive(sig) {
    try {
        var p = JSON.parse(localStorage.getItem(_BACKUP_PAUSE_KEY) || 'null');
        if (!p || p.sig !== sig) return false;
        var at = Date.parse(p.at);
        return !isNaN(at) && Date.now() >= at && Date.now() - at < _BACKUP_PAUSE_MS;
    } catch (_) { return false; }
}
function dashv2_pauseBackupReminder() {
    var sig = window._dashv2BackupSig;
    if (!sig) return;
    try { localStorage.setItem(_BACKUP_PAUSE_KEY, JSON.stringify({ sig: sig, at: new Date().toISOString() })); } catch (_) {}
    // Save to the vault now, not on the next settings sync (which waits for
    // two quiet 2-second ticks): a restart right after "Not now" lost it.
    try {
        if (window.SafeKeepOS && typeof window.SafeKeepOS.saveDeviceSettings === 'function') window.SafeKeepOS.saveDeviceSettings(_rlqCollectAppSettings());
    } catch (_) {}
    dashv2_renderHealth();
}
async function dashv2_renderHealth() {
    var list = document.getElementById('dashv2-health-list');
    if (!list) return;
    var html = '';
    // 1. Encrypted backup. The flash drive's own record of its last backup comes
    //    first (it survives moving the .7z off the Transfer Drive); without
    //    one, the newest dated .7z on the Transfer Drive.
    var names = [], rec = null, changes = null;
    try {
        var os = window.SafeKeepOS;
        var listed = os && typeof os.listBackups === 'function' ? await os.listBackups() : [];
        names = typeof rlq_mergeDriveListing === 'function' ? await rlq_mergeDriveListing(listed) : listed;
        if (os && typeof os.loadLastBackup === 'function') rec = await os.loadLastBackup();
        if (os && typeof os.loadBackupChanges === 'function') changes = await os.loadBackupChanges();
    } catch (_) { names = names || []; }
    var newest = null;
    (names || []).forEach(function (n) {
        if (!/\.7z$/i.test(n)) return;
        var m = /(\d{4})-(\d{2})-(\d{2})/.exec(n);
        if (!m) return;
        var d = new Date(+m[1], +m[2] - 1, +m[3]);
        if (!newest || d > newest) newest = d;
    });
    var backupBtn = '<button type="button" class="skb-btn dashv2-health-btn" onclick="showState(\'state-reliquary\')">Back up now</button>';
    var fmtDate = function (d) { return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); };
    var daysSince = function (d) { return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000)); };
    var ago = function (days) { return days === 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago'; };
    var recDate = rec && rec.date ? new Date(rec.date) : null;
    if (recDate && !isNaN(recDate)) {
        var days = daysSince(recDate);
        var ITEM = { seed: 'seed', codex: 'notes', settings: 'settings & saved wallets', cipher: 'passphrases', twofa: '2FA', documents: 'documents' };
        var what = (rec.items || []).map(function (k) { return ITEM[k] || k; }).join(', ');
        var onDrive = rec.filename && (names || []).indexOf(rec.filename) !== -1;
        var detail = fmtDate(recDate) + (what ? ' · ' + what : '') +
            (onDrive ? ' · on the Transfer Drive' : ' · no longer on the Transfer Drive: make sure you kept a copy');
        if (changes && changes.tracked && changes.changed) {
            var sig = _dashv2PauseSig(changes.items, rec.date);
            window._dashv2BackupSig = sig;
            html += _dashv2PauseActive(sig)
                ? _dashv2HealthItem('ok', 'Changes since your last backup \u00b7 reminder paused',
                    _dashv2BackupChanges(changes.items) + ' · last backup ' + ago(days) + '. The reminder comes back if something else changes, or in a week.', backupBtn)
                : _dashv2HealthItem('warn', 'Changes since your last backup',
                    _dashv2BackupChanges(changes.items) + ' · last backup ' + ago(days) + ', ' + detail,
                    '<div class="dashv2-health-actions">' + backupBtn +
                    '<button type="button" class="skb-btn dashv2-health-btn" onclick="dashv2_pauseBackupReminder()">Not now</button></div>');
        } else if (changes && changes.tracked) {
            html += days > 30
                ? _dashv2HealthItem('warn', 'Last backup is ' + days + ' days old', 'No changes since · ' + detail, backupBtn)
                : _dashv2HealthItem('ok', 'Last backup ' + ago(days) + ' · no changes since', detail, '');
        } else {
            if (changes && changes.tracked === false) detail += ' · Changes aren\u2019t tracked yet: your next backup starts tracking them.';
            html += days > 30
                ? _dashv2HealthItem('warn', 'Last backup is ' + days + ' days old', detail, backupBtn)
                : _dashv2HealthItem('ok', 'Last backup ' + ago(days), detail, '');
        }
    } else if (newest) {
        var d2 = daysSince(newest);
        html += _dashv2HealthItem(d2 > 30 ? 'warn' : 'ok', 'Backup on the Transfer Drive from ' + fmtDate(newest),
            'Not made on this flash drive (or before it kept a record). Make one here to keep track.', backupBtn);
    } else {
        html += _dashv2HealthItem('warn', 'No backup made on this flash drive yet', 'Make one, then send it to your phone with the Courier.', backupBtn);
    }
    // Seed not kept on this flash drive (Device Options → Seed storage).
    var _ssTemp = (typeof _isEphemeralBoot === 'function' && _isEphemeralBoot()) || (typeof _vaultVolatile !== 'undefined' && _vaultVolatile);
    if (!_ssTemp && !_seedKept()) {
        html += _dashv2HealthItem('ok', 'Seed not kept on this flash drive',
            'It\u2019s in memory until you lock or shut down. Keep your SeedQR and words safe: they\u2019re the only copies.', '');
    }
    // 2. Transfer Drive
    var mounted = /\bMOUNTED\b/i.test(_dashv2Text('status-transfer-label')) && !/UNMOUNTED/i.test(_dashv2Text('status-transfer-label'));
    html += mounted
        ? _dashv2HealthItem('ok', 'Transfer Drive ready', 'For backups, PSBTs and the Courier', '')
        : _dashv2HealthItem('warn', 'Transfer Drive not mounted', 'Open the Transfer Hub to mount it', '<button type="button" class="skb-btn dashv2-health-btn" onclick="showState(\'state-archive\')">Open</button>');
    // 3. Version
    var ver = _dashv2Text('dash-version');
    // An update file on the Transfer Drive newer than this SafeKeep (by the
    // version in its name; the updater checks the file itself).
    var newer = null;
    try {
        var cur = /^v(\d+)\.(\d+)/.exec(ver);
        var tempSession = typeof _isEphemeralBoot === 'function' && _isEphemeralBoot();   // updates need the vault
        var files = !tempSession && window.SafeKeepOS && typeof window.SafeKeepOS.listUpdateFiles === 'function' ? await window.SafeKeepOS.listUpdateFiles() : [];
        (files || []).forEach(function (n) {
            var m = /^SafeKeep-Update-v(\d+)\.(\d+)/.exec(n);
            if (!m || !cur) return;
            var v = [+m[1], +m[2]];
            if ((v[0] > +cur[1] || (v[0] === +cur[1] && v[1] > +cur[2])) && (!newer || v[0] > newer[0] || (v[0] === newer[0] && v[1] > newer[1]))) newer = v;
        });
    } catch (_) { newer = null; }
    var verTitle = /^v\d/.test(ver) ? 'SafeKeep ' + ver.split(' \u00b7 ').slice(0, 2).join(' \u00b7 ') : 'SafeKeep (' + ver + ')';
    html += newer
        ? _dashv2HealthItem('warn', 'Update ready on the Transfer Drive: v' + newer[0] + '.' + newer[1], 'This is ' + verTitle + '. Install it from Device Options \u2192 Update SafeKeep.',
            '<button type="button" class="skb-btn dashv2-health-btn" onclick="dashv2_openUpdate()">Update</button>')
        : _dashv2HealthItem('ok', verTitle, '', '');
    list.innerHTML = html;
}
function dashv2_render() {
    // On the full Dashboard all tools show (no drawer), so screen readers must see them too.
    var ac = document.getElementById('dash-advanced-content');
    if (ac && !document.body.classList.contains('tool-active')) ac.setAttribute('aria-hidden', 'false');
    try { dashv2_renderWallet(); } catch (e) { console.warn('[dashv2] wallet:', e && e.message); }
    dashv2_renderHealth().catch(function (e) { console.warn('[dashv2] health:', e && e.message); });
}
document.addEventListener('DOMContentLoaded', function () {
    // The icon rail hides tool names: give each tool card its name as a
    // tooltip and an accessible name.
    document.querySelectorAll('.dash-tool-card').forEach(function (c) {
        var n = c.querySelector('.dash-tool-name');
        var sub = c.querySelector('.dash-tool-subtitle');
        if (!n) return;
        var name = n.textContent.trim();
        if (!c.title) c.title = name + (sub ? ' \u2014 ' + sub.textContent.trim() : '');
        if (!c.getAttribute('aria-label')) c.setAttribute('aria-label', name);
    });
    var ss = document.getElementById('sidebar-seed-status');
    if (ss && !ss.title) ss.title = 'Back to the Dashboard';
    var mo = new MutationObserver(function () { try { dashv2_renderWallet(); } catch (_) {} });
    ['dash-fingerprint', 'dash-vault-fingerprint', 'dash-word-count', 'dash-identity-label'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) mo.observe(el, { childList: true, characterData: true, subtree: true });
    });
    // Health follows the Transfer Drive and version lines, which are filled in
    // a moment after start-up (the drive mounts in the background).
    var _hTimer = null;
    var moH = new MutationObserver(function () {
        clearTimeout(_hTimer);
        _hTimer = setTimeout(function () {
            var dash = document.getElementById('state-dashboard');
            if (dash && dash.style.display !== 'none' && typeof dashv2_renderHealth === 'function') {
                dashv2_renderHealth().catch(function () {});
            }
        }, 300);
    });
    ['status-transfer-label', 'dash-version'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) moH.observe(el, { childList: true, characterData: true, subtree: true });
    });
    // "Changes since your last backup" is worked out by the OS every 10 s;
    // keep the card current while the Dashboard is open.
    setInterval(function () {
        var dash = document.getElementById('state-dashboard');
        if (dash && dash.style.display !== 'none' && !document.hidden && typeof dashv2_renderHealth === 'function') {
            dashv2_renderHealth().catch(function () {});
        }
    }, 15000);
    try { dashv2_renderWallet(); } catch (_) {}
});

