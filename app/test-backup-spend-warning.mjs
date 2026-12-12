/**
 * test-backup-spend-warning.mjs — Encrypted Backup and a multisig wallet's
 * keys, in the BUILT app.
 *
 * The Master Seed item holds the master seed and the Seed Vault's seeds. A
 * saved 2-of-3 {A, B, C}: A is the master seed, B ("Mom") is in the Seed
 * Vault, so a backup with both could spend on its own.
 *   1. With the Master Seed: "Master seed only" / "…and the Seed Vault's
 *      seeds (1 seed)", and "Master seed only" chosen by default here.
 *   2. With the Seed Vault: the warning names the wallet and the keys; the
 *      backup is refused until "this backup can spend" is typed; then the
 *      request carries seedVault: true.
 *   3. "Back up the master seed only": no warning; seedVault: false.
 *   4. A Seed Vault seed that isn't a key: no warning, Seed Vault included.
 *   5. A 1-of-2 wallet the master seed alone can spend: warned even with
 *      "Master seed only", which isn't offered as the way out.
 *   6. An empty Seed Vault: no choice shown.
 *   7. The OS: "seedVault": false leaves seed-vault*.json out of the 7z.
 *
 * Needs `npm run build` first and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-backup-spend-warning.mjs
 */
import { existsSync, readFileSync } from 'node:fs';
import * as bip39 from '@scure/bip39';
import { HDKey } from '@scure/bip32';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };

const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium',
].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }

const WORDS = {
    A: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    B: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
    C: 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above',
    D: 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong',
};
const root = {}, FP = {};
for (const k of Object.keys(WORDS)) { root[k] = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(WORDS[k], '')); FP[k] = (root[k].fingerprint >>> 0).toString(16).padStart(8, '0').toUpperCase(); }
const key = (k) => `[${FP[k].toLowerCase()}/48'/0'/0'/2']${root[k].derive("m/48'/0'/0'/2'").publicExtendedKey}/<0;1>/*`;
const FAMILY = `wsh(sortedmulti(2,${key('A')},${key('B')},${key('C')}))`;
const SOLO = `wsh(multi(1,${key('A')},${key('C')}))`;

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(app.href);
await page.waitForFunction(() => typeof window.rlq_renderSeedScope === 'function' && window.SafeKeepOS, null, { timeout: 30000 });

// Open the backup screen with this vault, and confirm the Master Seed.
const arm = (o) => page.evaluate(async (o) => {
    const os = window.SafeKeepOS;
    window.__t = { requests: [] };
    os.getFingerprint = () => o.master;
    os.seedVaultAvailable = () => true;
    os.loadSeedVault = async () => o.vault.map((e) => ({ ...e, mnemonic: 'x', added: '' }));
    os.loadSavedWallets = async () => o.wallets.map((w) => ({ name: w[0], descriptor: w[1], added: '' }));
    os.createReliquary = async (sel, pw, payload, opts) => { window.__t.requests.push({ sel, opts }); return { created: true, filename: 'Safekeep_backup_2026-12-12.7z' }; };
    window.vaultTransferDriveHandle = window.vaultTransferDriveHandle || {};
    showState('state-reliquary');
    rlq_init();
    rlq_onSeedClick();
    document.getElementById('rlq-seed-confirm-input').value = 'Yes';
    rlq_confirmSeed();
    await new Promise((r) => setTimeout(r, 400));
    return snap();
    function snap() {
        const sc = document.getElementById('rlq-seed-scope'), w = document.getElementById('rlq-spend-warning');
        return { scope: sc.style.display !== 'none', scopeText: sc.textContent.replace(/\s+/g, ' '),
                 master: document.getElementById('rlq-scope-master').checked, all: document.getElementById('rlq-scope-all').checked,
                 warn: w.style.display !== 'none', warnText: w.textContent.replace(/\s+/g, ' '),
                 masterOnlyBtn: [...w.querySelectorAll('button')].some((b) => b.textContent === 'Back up the master seed only') };
    }
}, o);
const state = () => page.evaluate(() => {
    const sc = document.getElementById('rlq-seed-scope'), w = document.getElementById('rlq-spend-warning');
    return { scope: sc.style.display !== 'none', master: document.getElementById('rlq-scope-master').checked, all: document.getElementById('rlq-scope-all').checked,
             warn: w.style.display !== 'none', warnText: w.textContent.replace(/\s+/g, ' '),
             masterOnlyBtn: [...w.querySelectorAll('button')].some((b) => b.textContent === 'Back up the master seed only') };
});
const PW = 'correct horse battery staple orbit lantern velvet 9431';
const exportNow = () => page.evaluate(async (pw) => {
    document.getElementById('rlq-backup-password').value = pw;
    document.getElementById('rlq-confirm-password').value = pw;
    window.__t.requests = [];
    await rlq_export();
    await new Promise((r) => setTimeout(r, 200));
    return { requests: window.__t.requests };
}, PW);
const choose = (id) => page.evaluate((id) => { document.getElementById(id).checked = true; rlq_onSeedScope(); }, id);

const VAULT = [{ name: 'Mom', fingerprint: FP.B }];
console.log('1. The choice under Master Seed');
let r = await arm({ master: FP.A, vault: VAULT, wallets: [['Family', FAMILY]] });
ck('shown once the Master Seed is confirmed, with the Seed Vault count', r.scope && /Master seed only/.test(r.scopeText) && /Master seed and the Seed Vault’s seeds \(1 seed\)/.test(r.scopeText), r.scopeText);
ck('"Master seed only" is chosen by default when the Seed Vault would make it spend', r.master && !r.all && !r.warn, JSON.stringify(r));
ck('says what it checks and what it can\'t', /can’t check wallets you haven’t saved/.test(r.scopeText) && /keys used with a passphrase/.test(r.scopeText));

console.log('2. With the Seed Vault');
await choose('rlq-scope-all');
r = await state();
ck('the warning names the wallet, the keys and the threshold',
    r.warn && /This backup could spend from “Family” on its own\./.test(r.warnText) && /It would hold 2 of that wallet’s 3 keys/.test(r.warnText)
    && r.warnText.includes(FP.A + ', the master seed') && r.warnText.includes(FP.B + ', Seed Vault: Mom') && /2 are enough to spend/.test(r.warnText), r.warnText);
ck('offers "Back up the master seed only"', r.masterOnlyBtn);
let ex = await exportNow();
ck('the backup is refused until confirmed', ex.requests.length === 0, JSON.stringify(ex));
await page.evaluate(() => { document.getElementById('rlq-spend-input').value = 'yes'; rlq_spendConfirm(); });
r = await state();
ck('a wrong phrase doesn\'t confirm', !/Confirmed:/.test(r.warnText));
await page.evaluate(() => { document.getElementById('rlq-spend-input').value = '  This Backup  can spend '; rlq_spendConfirm(); });
r = await state();
ck('"this backup can spend" confirms (any case and spacing)', /Confirmed: this backup will be able to spend on its own/.test(r.warnText), r.warnText);
ex = await exportNow();
ck('then the backup is made, with the Seed Vault (seedVault: true)', ex.requests.length === 1 && ex.requests[0].sel.includes('seed') && ex.requests[0].opts.seedVault === true, JSON.stringify(ex));

console.log('3. Back up the master seed only');
await choose('rlq-scope-all');
await page.evaluate(() => rlq_backupMasterOnly());
r = await state();
ck('"Back up the master seed only": the choice switches, the warning goes', r.master && !r.warn, JSON.stringify(r));
ex = await exportNow();
ck('the backup is made without the Seed Vault (seedVault: false)', ex.requests.length === 1 && ex.requests[0].opts.seedVault === false, JSON.stringify(ex));
await choose('rlq-scope-all');
r = await state();
ck('switching back to the Seed Vault asks again (the confirmation doesn\'t carry over)', r.warn && !/Confirmed:/.test(r.warnText));

console.log('4. A Seed Vault seed that isn\'t one of the keys');
r = await arm({ master: FP.A, vault: [{ name: 'Dad', fingerprint: FP.D }], wallets: [['Family', FAMILY]] });
ck('no warning, and the Seed Vault is included by default', r.all && !r.warn, JSON.stringify(r));

console.log('5. A wallet the master seed alone can spend from');
r = await arm({ master: FP.A, vault: VAULT, wallets: [['Solo', SOLO]] });
ck('warned even with "Master seed only", which isn\'t offered as the way out', r.warn && /could spend from “Solo”/.test(r.warnText) && !r.masterOnlyBtn, JSON.stringify(r));

console.log('6. An empty Seed Vault');
r = await arm({ master: FP.A, vault: [], wallets: [['Family', FAMILY]] });
ck('no choice shown, no warning (the master seed alone holds 1 of 2 needed)', !r.scope && !r.warn, JSON.stringify(r));

console.log('7. The OS leaves the Seed Vault out when asked');
{
    const boot = readFileSync(new URL('../usbbootdrive/safekeep-boot.sh', import.meta.url), 'utf8');
    const bridge = readFileSync(new URL('./shared/boot.js', import.meta.url), 'utf8');
    ck('the request carries seedVault; missing means true, as before', /seedVault: !\(opts && opts\.seedVault === false\)/.test(bridge) && /seed_vault = data\.get\('seedVault', True\)/.test(boot));
    ck('only true or false accepted', /if not isinstance\(seed_vault, bool\):\n\s+fail\(/.test(boot));
    ck('false: 7z excludes seed-vault*.json', /excludes = \['-xr!seed-vault\*\.json', '-xr!SEED_VAULT\*\.json'\]/.test(boot) && /'-p' \+ password\] \+ excludes \+ \[out\] \+ sources/.test(boot));
}

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\ntest-backup-spend-warning: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
