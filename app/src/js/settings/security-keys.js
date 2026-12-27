// ===========================================================================
// SETTINGS → SECURITY KEYS — unlocking the vault with a FIDO2 key
// ===========================================================================
// SECURITY_KEY_DESIGN.md, Part 1. Like Change Master Passphrase, the work
// happens outside the app: SafeKeepOS.manageSecurityKeys() locks the vault
// and safekeep-boot.sh runs manage-security-key in native dialogs. The app
// only reads the summary unlock-vault.sh left in RAM: how this session
// unlocked, whether the vault has a Master Passphrase, and each key's name
// and date.
async function skSettingsRefresh() {
    const status = document.getElementById('settings-sk-status');
    const btn = document.getElementById('settings-sk-manage-btn');
    const ppBtn = document.getElementById('settings-pp-change-btn');
    const ppNote = document.getElementById('settings-pp-keys-note');
    const os = window.SafeKeepOS;
    const onStick = !!(os && os.isBootDrive && os.isBootDrive());
    if (btn) btn.disabled = !onStick;
    if (!status) return;
    if (!onStick) {
        status.textContent = 'You can manage security keys when SafeKeep runs from its USB flash drive.';
        status.style.color = 'var(--skb-text-muted)';
        return;
    }
    const m = os && typeof os.getUnlockMethods === 'function' ? await os.getUnlockMethods() : null;
    status.style.color = 'var(--skb-text)';
    if (!m) {
        status.textContent = '';
        return;
    }
    const mode = !m.passphrase ? 'a security key only' : m.keys.length ? 'your Master Passphrase or a security key' : 'your Master Passphrase';
    let text = 'This vault unlocks with ' + mode + '.';
    if (m.keys.length) {
        text += ' Security keys: ' + m.keys.map((k) => k.name + (k.added ? ' (added ' + k.added + ')' : '')).join(', ') + '.';
        if (m.keys.length === 1 && !m.passphrase) {
            text += ' Only one security key can open it: a spare, kept somewhere else, protects you if it is lost or broken.';
        }
    }
    status.textContent = text;
    // A vault with security keys only has no Master Passphrase to change.
    for (const el of [ppBtn, document.getElementById('settings-pp-intro'), document.getElementById('settings-pp-paper')]) {
        if (el) el.style.display = m.passphrase === false ? 'none' : '';
    }
    if (ppNote) {
        ppNote.style.display = m.passphrase === false ? 'block' : 'none';
        ppNote.textContent = m.passphrase === false
            ? 'This vault has no Master Passphrase: it unlocks with a security key only. You can add a passphrase back under Security Keys.'
            : '';
    }
}

function skSettingsStart() {
    const box = document.getElementById('settings-sk-confirm');
    if (box) box.style.display = 'block';
    const go = document.getElementById('settings-sk-go-btn');
    if (go) go.focus();
}

function skSettingsCancel() {
    const box = document.getElementById('settings-sk-confirm');
    if (box) box.style.display = 'none';
}

async function skSettingsLockAndManage() {
    const os = window.SafeKeepOS;
    if (!os || typeof os.manageSecurityKeys !== 'function') return;
    const go = document.getElementById('settings-sk-go-btn');
    if (go) { go.disabled = true; go.textContent = 'Locking…'; }
    // Wipe sensitive session data before the window closes, as Power Options do.
    try { if (typeof _fullSessionWipe === 'function') _fullSessionWipe(); } catch (_) {}
    try { await os.manageSecurityKeys(); } catch (err) { console.error('[SECURITY KEY] request failed:', err); }
    // Still here (the dev host, or the signal didn't land): let them try again.
    if (go) { go.disabled = false; go.textContent = 'Lock and Manage'; }
}

