/**
 * test-backup-changes.mjs — "Changes since your last backup" on the
 * Dashboard's Health card, in the BUILT app.
 *
 * safekeep-backup-state.py (tested in usbbootdrive/tests/test-backup-state.py)
 * writes /media/.safekeep-vault/.backup-changes.json. This opens
 * dist/boot.html in Chromium, serves that file and the last-backup record
 * through a stand-in fetch, and checks what the Health card says:
 *
 *   1. Changes: a warning with what changed, and Back up now.
 *   1b. "Not now" pauses that warning: a calm line instead, back when
 *      something else changes, after 7 days, or after a new backup;
 *      a settings change alone doesn't bring it back; kept in the saved
 *      settings (safekeepBackupPause, allowed in all three places).
 *   2. No changes: green, "no changes since".
 *   3. Not tracked yet (a backup from before this): the usual line, plus a
 *      note that the next backup starts tracking.
 *   4. No changes file at all: the card as before.
 *   5. A bad or hostile file can't break the card or inject markup.
 *   6. The version line mentions updating only when a newer update file
 *      is on the Transfer Drive.
 *   7. The backup screen's Select all.
 *
 * Needs `npm run build` first and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-backup-changes.mjs
 */
import { existsSync } from 'node:fs';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };

const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium',
].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(app.href);
await page.waitForFunction(() => typeof window.dashv2_renderHealth === 'function' && window.SafeKeepOS && typeof window.SafeKeepOS.loadBackupChanges === 'function', null, { timeout: 30000 });

const DAY = 86400000;
// Serve the vault's two record files; everything else as usual.
async function health(changes, lastBackupDaysAgo = 11, backupStamp = '') {
    return page.evaluate(async ({ changes, ago, DAY, stamp }) => {
        const rec = { date: stamp || new Date(Math.floor((Date.now() - ago * DAY) / DAY) * DAY).toISOString(), filename: 'Safekeep_backup_2026-11-19.7z', items: ['codex', 'cipher', 'documents'] };
        const realFetch = window.__realFetch || (window.__realFetch = window.fetch.bind(window));
        window.fetch = async (url, opts) => {
            const u = String(url);
            if (u.endsWith('/.safekeep-vault/.last-backup.json')) return new Response(JSON.stringify(rec));
            if (u.endsWith('/.safekeep-vault/.backup-changes.json')) {
                return changes === undefined ? new Response('', { status: 404 }) : new Response(typeof changes === 'string' ? changes : JSON.stringify(changes));
            }
            return realFetch(url, opts);
        };
        window.SafeKeepOS.listBackups = async () => ['Safekeep_backup_2026-11-19.7z'];
        const parsed = await window.SafeKeepOS.loadBackupChanges();
        await window.dashv2_renderHealth();
        const first = document.querySelector('#dashv2-health-list > *');
        return {
            parsed,
            text: first ? first.textContent.replace(/\s+/g, ' ').trim() : '',
            warn: !!(first && first.querySelector('.dashv2-dot--warn')),
            button: !!(first && /Back up now/.test(first.textContent)),
            notNow: !!(first && [...first.querySelectorAll('button')].some((b) => b.textContent === 'Not now')),
            html: first ? first.innerHTML : '',
        };
    }, { changes, ago: lastBackupDaysAgo, DAY, stamp: backupStamp });
}

console.log('1. Changes since the last backup');
let h = await health({ tracked: true, changed: true, items: {
    codex: { added: 2, edited: 1, removed: 0 }, documents: { added: 0, edited: 0, removed: 1 },
    twofa: { added: 0, edited: 1, removed: 0 }, settings: { notInBackup: true }, cipher: { other: true } } });
ck('a warning headed "Changes since your last backup", with Back up now', h.warn && h.button && /^Changes since your last backup/.test(h.text), h.text);
ck('it says what changed, in words',
    /2 new notes, 1 edited note, passphrases changed, 1 deleted document, 2FA codes changed, settings & saved wallets not in the last backup/.test(h.text), h.text);
ck('and when the last backup was', /last backup 11 days ago, /.test(h.text), h.text);
h = await health({ tracked: true, changed: true, items: { codex: { added: 1, edited: 0, removed: 0 } } }, 0);
ck('one change, backed up today', /1 new note · last backup today/.test(h.text) && h.warn, h.text);

console.log('1b. Not now');
await page.evaluate(() => localStorage.removeItem('safekeepBackupPause'));
const CH = { tracked: true, changed: true, items: { codex: { added: 2, edited: 0, removed: 0 } } };
h = await health(CH);
ck('the warning offers "Not now" next to "Back up now"', h.warn && h.button && h.notNow, h.text);
h = await page.evaluate(async () => {
    window.__dsSaved = null;
    window.SafeKeepOS.saveDeviceSettings = (s) => { window.__dsSaved = s; return true; };
    dashv2_pauseBackupReminder();
    window.__dsImmediate = window.__dsSaved && window.__dsSaved.safekeepBackupPause;
    await new Promise((r) => setTimeout(r, 300));
    const first = document.querySelector('#dashv2-health-list > *');
    return { text: first.textContent.replace(/\s+/g, ' ').trim(), warn: !!first.querySelector('.dashv2-dot--warn'),
             buttons: [...first.querySelectorAll('button')].map((b) => b.textContent), saved: localStorage.getItem('safekeepBackupPause') };
});
ck('Not now: a calm line saying the reminder is paused, Back up now still there', !h.warn && /Changes since your last backup · reminder paused/.test(h.text) && /2 new notes/.test(h.text) && /comes back if something else changes, or in a week/.test(h.text) && JSON.stringify(h.buttons) === '["Back up now"]', JSON.stringify(h));
ck('sent to the vault at once, not on the next settings sync (a quick restart lost it)', await page.evaluate(() => !!window.__dsImmediate && /"sig":/.test(window.__dsImmediate)));
ck('remembered in the saved settings (no note contents, just counts)', /"sig":/.test(h.saved) && /"at":/.test(h.saved) && h.saved.length < 1024, h.saved);
h = await health(CH);
ck('the same changes on the next visit (or after a restart): still paused', !h.warn && /reminder paused/.test(h.text), h.text);
h = await health({ tracked: true, changed: true, items: { codex: { added: 2, edited: 0, removed: 0 }, settings: { added: 0, edited: 1, removed: 0 } } });
ck('a settings change alone (saving the pause is one) doesn\'t bring it back', !h.warn && /reminder paused/.test(h.text), h.text);
h = await health({ tracked: true, changed: true, items: { codex: { added: 3, edited: 0, removed: 0 } } });
ck('something else changes (a third note): the warning is back, with Not now', h.warn && h.notNow && /3 new notes/.test(h.text), h.text);
await health(CH); await page.evaluate(() => dashv2_pauseBackupReminder());
await page.evaluate(() => { const p = JSON.parse(localStorage.getItem('safekeepBackupPause')); p.at = new Date(Date.now() - 8 * 86400000).toISOString(); localStorage.setItem('safekeepBackupPause', JSON.stringify(p)); });
h = await health(CH);
ck('after a week: the warning is back', h.warn && h.notNow, h.text);
await page.evaluate(() => dashv2_pauseBackupReminder());
h = await health(CH, 0, new Date(Date.now() - 3600000).toISOString());
ck('after a new backup, new changes: the warning again (a pause never outlives its backup)', h.warn && h.notNow, h.text);
await page.evaluate(() => localStorage.removeItem('safekeepBackupPause'));
{
    const { readFileSync } = await import('node:fs');
    const html = readFileSync(new URL('./boot.html', import.meta.url), 'utf8');
    const boot = readFileSync(new URL('../usbbootdrive/safekeep-boot.sh', import.meta.url), 'utf8');
    ck('safekeepBackupPause is allowed in all three places (head loader, app list, Settings Watcher)',
        /_skbDsKeys = \[[^\]]*'safekeepBackupPause'/.test(html) && /_RLQ_APP_SETTINGS_KEYS = \[[\s\S]*?'safekeepBackupPause'[\s\S]*?\];/.test(html) && /ALLOWED = \([^)]*'safekeepBackupPause'/.test(boot));
}

console.log('2. No changes');
h = await health({ tracked: true, changed: false, items: {} });
ck('green, "no changes since", no button', !h.warn && !h.button && /Last backup 11 days ago · no changes since/.test(h.text), h.text);
h = await health({ tracked: true, changed: false, items: {} }, 45);
ck('still warns after 30 days', h.warn && h.button && /Last backup is 45 days old/.test(h.text) && /No changes since/.test(h.text), h.text);

console.log('3. Not tracked yet');
h = await health({ tracked: false });
ck('the usual line, plus that the next backup starts tracking', !h.warn && /Last backup 11 days ago/.test(h.text) && /aren’t tracked yet: your next backup starts tracking them/.test(h.text), h.text);

console.log('4. No changes file');
h = await health(undefined);
ck('the card as before', h.parsed === null && /Last backup 11 days ago/.test(h.text) && !/tracked|changes since/i.test(h.text), h.text);

console.log('5. Bad files');
h = await health('not json');
ck('unreadable: ignored', h.parsed === null && /Last backup 11 days ago/.test(h.text), h.text);
h = await health({ tracked: true, changed: true, items: { codex: { added: '<img src=x onerror=alert(1)>', edited: -3, removed: 2.5 }, '<b>x</b>': { notInBackup: true } } });
ck('odd numbers and unknown items are dropped; no markup gets in',
    !/<img|onerror|<b>x<\/b>/.test(h.html) && /^Changes since your last backup/.test(h.text) && /Something changed|notes/.test(h.text), h.text);

console.log('6. The version line, and update files on the Transfer Drive');
async function versionLine(files, ver = 'v1.70 · build 616 · cad09c2 · 2026-11-30') {
    return page.evaluate(async ({ files, ver }) => {
        const el = document.getElementById('dash-version');
        if (el) el.textContent = ver;
        window.SafeKeepOS.listUpdateFiles = async () => files;
        await window.dashv2_renderHealth();
        const row = [...document.querySelectorAll('#dashv2-health-list > *')].find((r) => /SafeKeep v|Update ready/.test(r.textContent));
        return row ? { text: row.textContent.replace(/\s+/g, ' ').trim(), warn: !!row.querySelector('.dashv2-dot--warn'), button: !!row.querySelector('button') } : null;
    }, { files, ver });
}
let v = await versionLine([]);
ck('no update file: just the version, nothing about updating', v && !v.warn && !v.button && /SafeKeep v1\.70 · build 616/.test(v.text) && !/Update/.test(v.text), v && v.text);
v = await versionLine(['SafeKeep-Update-v1.70.tar', 'SafeKeep-Update-v1.69.tar']);
ck('the same or an older version on the drive: nothing about updating', v && !v.warn && !/Update/.test(v.text), v && v.text);
v = await versionLine(['SafeKeep-Update-v1.71.tar', 'SafeKeep-Update-v1.72 (1).tar', 'SafeKeep-Update-v1.69.tar']);
ck('a newer one: "Update ready on the Transfer Drive", the newest version, and an Update button',
    v && v.warn && v.button && /Update ready on the Transfer Drive: v1\.72/.test(v.text) && /This is SafeKeep v1\.70 · build 616/.test(v.text), v && v.text);
v = await versionLine(['SafeKeep-Update-v2.0.tar']);
ck('a newer major version counts', v && /Update ready on the Transfer Drive: v2\.0/.test(v.text), v && v.text);
const opened = await page.evaluate(() => { window.dashv2_openUpdate(); const d = document.querySelector('details.dash-settings'); return !!(d && d.open); });
ck('Update opens Device Options', opened);

console.log('7. Backup screen: Select all');
const sel = await page.evaluate(() => {
    const ITEMS = ['codex', 'documents', 'settings', 'cipher', 'twofa'];
    const get = (k) => document.getElementById('rlq-chk-' + k);
    const all = document.getElementById('rlq-chk-all');
    const state = () => ({ items: ITEMS.map((k) => get(k).checked), seed: get('seed').checked, all: all.checked, dash: all.indeterminate });
    rlq_init();
    const out = { start: state() };
    all.click();
    out.allOn = state();
    get('documents').click();
    out.oneOff = state();
    get('documents').click();
    out.backOn = state();
    // The seed keeps its own "Type Yes" step; unchecking Select all clears it too.
    get('seed').closest('label').click();
    out.seedModal = document.getElementById('rlq-seed-modal').style.display;
    document.getElementById('rlq-seed-confirm-input').value = 'Yes';
    rlq_confirmSeed();
    out.seedOn = state();
    all.click();
    out.allOff = state();
    out.seedConfirmedAfter = _rlqSeedConfirmed;
    get('codex').click();
    out.oneOn = state();
    return out;
});
ck('starts with nothing selected', sel.start.items.every((x) => !x) && !sel.start.all && !sel.start.dash);
ck('Select all ticks every item but the Master Seed', sel.allOn.items.every(Boolean) && !sel.allOn.seed && sel.allOn.all && !sel.allOn.dash, JSON.stringify(sel.allOn));
ck('unticking one item turns Select all into a dash; ticking it again, back to checked', !sel.oneOff.all && sel.oneOff.dash && sel.backOn.all && !sel.backOn.dash);
ck('the Master Seed still asks for "Yes" on its own', sel.seedModal === 'block' && sel.seedOn.seed);
ck('unticking Select all clears everything, the confirmed seed too', sel.allOff.items.every((x) => !x) && !sel.allOff.seed && !sel.allOff.all && sel.seedConfirmedAfter === false, JSON.stringify(sel.allOff));
ck('one item ticked by hand: a dash', sel.oneOn.dash && !sel.oneOn.all);

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\ntest-backup-changes: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
