// ===========================================================================
// SETTINGS → MASTER PASSPHRASE — strength, and Change Master Passphrase
// ===========================================================================
// PASSPHRASE_STRENGTH_DESIGN.md, Part 3. The change itself happens outside
// the app: SafeKeepOS.changeMasterPassphrase() locks the vault as Lock does,
// and safekeep-boot.sh runs change-passphrase in native dialogs before the
// unlock prompt. The app only ever sees the rating unlock-vault.sh left
// (weak / fair / strong and the bits), never a passphrase.
const PP_RATING_TEXT = {
    weak: ['Weak', 'It is easy to guess: change it.'],
    fair: ['Fair', 'A long random password from a password manager, or 6 or more random words, would be safer.'],
    strong: ['Strong', ''],
};

async function ppRefreshRating() {
    const os = window.SafeKeepOS;
    const rating = os && typeof os.getPassphraseRating === 'function' ? await os.getPassphraseRating() : null;
    const banner = document.getElementById('dash-weak-passphrase-banner');
    if (banner) {
        banner.style.display = rating && rating.band === 'weak' ? 'block' : 'none';
        const bits = document.getElementById('dash-weak-passphrase-bits');
        if (bits && rating) bits.textContent = 'about ' + rating.bits + ' bits';
    }
    return rating;
}

async function ppSettingsRefresh() {
    const status = document.getElementById('settings-pp-status');
    const btn = document.getElementById('settings-pp-change-btn');
    const os = window.SafeKeepOS;
    const onStick = !!(os && os.isBootDrive && os.isBootDrive());
    if (btn) btn.disabled = !onStick;
    if (!status) return;
    if (!onStick) {
        status.textContent = 'You can change the Master Passphrase when SafeKeep runs from its USB flash drive.';
        status.style.color = 'var(--skb-text-muted)';
        return;
    }
    const rating = await ppRefreshRating();
    if (!rating) {
        status.textContent = '';
        return;
    }
    const [label, advice] = PP_RATING_TEXT[rating.band];
    status.textContent = ('This vault was unlocked with a passphrase rated ' + label + ' (about ' + rating.bits + ' bits). ' + advice).trim();
    status.style.color = rating.band === 'weak' ? 'var(--skb-danger)' : rating.band === 'fair' ? 'var(--skb-warning, #f59e0b)' : 'var(--skb-text)';
}

function ppSettingsStartChange() {
    const box = document.getElementById('settings-pp-confirm');
    if (box) box.style.display = 'block';
    const go = document.getElementById('settings-pp-go-btn');
    if (go) go.focus();
}

function ppSettingsCancel() {
    const box = document.getElementById('settings-pp-confirm');
    if (box) box.style.display = 'none';
}

/** Dashboard banner → open Device Options at the Master Passphrase section. */
function ppSettingsOpen() {
    const details = document.querySelector('details.dash-settings');
    if (details && !details.open) details.open = true;
    const section = document.getElementById('settings-passphrase-section');
    if (section) section.scrollIntoView({ block: 'start', behavior: 'smooth' });
    ppSettingsStartChange();
}

async function ppSettingsLockAndChange() {
    const os = window.SafeKeepOS;
    if (!os || typeof os.changeMasterPassphrase !== 'function') return;
    const go = document.getElementById('settings-pp-go-btn');
    if (go) { go.disabled = true; go.textContent = 'Locking…'; }
    // Wipe sensitive session data before the window closes, as Power Options do.
    try { if (typeof _fullSessionWipe === 'function') _fullSessionWipe(); } catch (_) {}
    try { await os.changeMasterPassphrase(); } catch (err) { console.error('[PASSPHRASE] change request failed:', err); }
    // Still here (the dev host, or the signal didn't land): let them try again.
    if (go) { go.disabled = false; go.textContent = 'Lock and Change'; }
}

window.addEventListener('load', function () { setTimeout(ppRefreshRating, 800); });

