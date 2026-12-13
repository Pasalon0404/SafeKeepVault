/**
 * test-entropy-save-vault.mjs — Entropy Generator → Save to the Seed Vault, in the BUILT app.
 *
 * A seed made in the Entropy Generator can go straight into the Seed Vault,
 * without passing through the clipboard:
 *   1. The section shows only when the Seed Vault is available on this flash
 *      drive (not in a Temporary Session, not when seeds aren't kept).
 *   2. Save stays off until the seed has a name AND "I've written these words
 *      down" is checked.
 *   3. It saves exactly the words shown, with the seed's fingerprint, through
 *      the Seed Vault's own code (_svAddSeed): same name rules, no duplicates.
 *   4. "Switch to It Now" uses the seed and clears the Entropy Generator.
 *   5. Copy Seed Words now sits under the technical details.
 *   6. The Seed Vault's own Add form still works (it shares the code).
 *   7. Reset Tool also wipes the word preview's device draw.
 * The OS side of the Seed Vault (the vault file) is stood in for in the page.
 *
 * Needs `npm run build` first and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-entropy-save-vault.mjs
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
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('dialog', (d) => d.accept());
await page.goto(app.href);
await page.waitForFunction(() => window.BtcMath && window.SafeKeepOS && typeof eob_generateSecureSeed === 'function' && typeof _svAddSeed === 'function', null, { timeout: 60000 });
await page.evaluate(() => {
    // The Seed Vault's OS side, in memory.
    window.__vault = { on: true, list: [], saves: 0 };
    window.SafeKeepOS.seedVaultAvailable = () => window.__vault.on;
    window.SafeKeepOS.loadSeedVault = async () => JSON.parse(JSON.stringify(window.__vault.list));
    window.SafeKeepOS.saveSeedVault = async (list) => { window.__vault.list = JSON.parse(JSON.stringify(list)); window.__vault.saves++; return { saved: true }; };
    window.SeedSession.set({ mnemonic: 'legal winner thank year wave sausage worth useful legal winner thank yellow', fingerprint: 'B8688DF1', wordCount: 12 });
    window.__make = async () => { _eobHasWork = false; eob_init('forge'); showState('state-entropy'); await eob_generateSecureSeed(); };
    window.__ui = () => {
        const $ = (id) => document.getElementById(id);
        return { shown: !$('eob-sv').hidden, form: !$('eob-sv-form').hidden, save: !$('eob-sv-save').disabled,
                 msg: $('eob-sv-msg').textContent, msgOk: $('eob-sv-msg').classList.contains('is-ok'), sw: !$('eob-sv-switch').hidden,
                 words: [...document.querySelectorAll('#eob-result-words .bip85-out-word')].map((e) => e.textContent).join(' ') };
    };
    window.__type = (name, written) => {
        document.getElementById('eob-sv-name').value = name; eob_svUpdate();
        document.getElementById('eob-sv-written').checked = written; eob_svUpdate();
    };
});
const ui = () => page.evaluate(() => __ui());

console.log('\n1. Shown only with a Seed Vault');
await page.evaluate(async () => { __vault.on = false; await __make(); });
let u = await ui();
ck('no Seed Vault here (Temporary Session, or seeds not kept): no save section', !u.shown && [12, 24].includes(u.words.split(' ').length), JSON.stringify(u));
await page.evaluate(async () => { __vault.on = true; await __make(); });
u = await ui();
ck('with a Seed Vault: the section shows under the words', u.shown && u.form, JSON.stringify(u));

console.log('\n2. Name and "written down" first');
ck('Save is off to start with', !u.save);
await page.evaluate(() => __type('Savings 2027', false));
ck('a name alone: still off', !(await ui()).save);
await page.evaluate(() => __type('', true));
ck('the box alone: still off', !(await ui()).save);
await page.evaluate(() => __type('   ', true));
ck('a name of only spaces: still off', !(await ui()).save);
await page.evaluate(() => __type('Savings 2027', true));
ck('a name and the box: on', (await ui()).save);

console.log('\n3. Saving');
const words = (await ui()).words;
await page.evaluate(() => eob_saveToVault());
u = await ui();
const saved = await page.evaluate(() => __vault.list);
const fp = await page.evaluate((m) => _recoveryFingerprint(m), words);
ck('saved once, with exactly the words shown, the name and the fingerprint', saved.length === 1 && saved[0].mnemonic === words && saved[0].name === 'Savings 2027' && saved[0].fingerprint === fp, JSON.stringify(saved.map((e) => ({ ...e, mnemonic: e.mnemonic.slice(0, 20) }))));
ck('…says so, hides the form and offers Switch to It Now', u.msgOk && u.msg.includes('Savings 2027 (' + fp + ') is now in the Seed Vault') && !u.form && u.sw, JSON.stringify(u));
ck('…without touching the clipboard', await page.evaluate(() => !/clipboard/.test(String(eob_saveToVault))));
await page.evaluate(async () => { await __make(); __type('savings 2027', true); await eob_saveToVault(); });
u = await ui();
ck('another seed with the same name (any case): refused, form still there', !u.msgOk && /already has that name/.test(u.msg) && u.form && (await page.evaluate(() => __vault.list.length)) === 1, JSON.stringify(u));
await page.evaluate(async (w) => { _eobForgedMnemonic = w; __type('Copy of savings', true); await eob_saveToVault(); }, words);
u = await ui();
ck('the same seed again under another name: refused', /already in the Seed Vault/.test(u.msg) && (await page.evaluate(() => __vault.list.length)) === 1, u.msg);
await page.evaluate(async () => { await __make(); __type('x'.repeat(41), true); });
ck('names are kept to 40 characters', await page.evaluate(() => document.getElementById('eob-sv-name').maxLength === 40));

console.log('\n4. Switch to It Now');
await page.evaluate(async () => { await __make(); __type('Spending', true); await eob_saveToVault(); });
const spend = await page.evaluate(() => __vault.list.find((e) => e.name === 'Spending'));
await page.evaluate(() => eob_svSwitch());
await page.waitForTimeout(300);
const after = await page.evaluate(() => ({ seed: window.SeedSession.get().mnemonic, label: window.SeedSession.get().label,
    forged: _eobForgedMnemonic, result: document.getElementById('eob-forge-result').style.display,
    words: document.getElementById('eob-result-words').textContent, dash: document.getElementById('state-dashboard').offsetParent !== null || document.body.dataset.state === 'state-dashboard' }));
ck('the seed in use is the one just saved', spend && after.seed === spend.mnemonic && /Spending/.test(after.label || ''), JSON.stringify({ label: after.label }));
ck('…and the Entropy Generator is cleared (the seed now lives in the Seed Vault)', after.forged === '' && after.result === 'none' && after.words === '', JSON.stringify(after));

console.log('\n5. Copy Seed Words');
const copy = await page.evaluate(() => [...document.querySelectorAll('button')].filter((b) => /eob_copyResult/.test(b.getAttribute('onclick') || '')).map((b) => !!b.closest('#eob-result-tech')));
ck('one Copy Seed Words button, under "Show technical details"', copy.length === 1 && copy[0] === true, JSON.stringify(copy));

console.log('\n6. The Seed Vault\'s own Add form');
{
    const r = await page.evaluate(async () => {
        await _svLoad();
        sv_openAdd(false);
        document.getElementById('sv-add-name').value = 'Typed in';
        _svBoxes.setWords('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'.split(' '));
        await sv_saveAdd();
        const ok = __vault.list.some((e) => e.name === 'Typed in');
        sv_openAdd(false);
        document.getElementById('sv-add-name').value = 'Spending';
        _svBoxes.setWords('zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong'.split(' '));
        await sv_saveAdd();
        const dupName = document.getElementById('sv-status')?.textContent || document.body.innerText;
        sv_closeAdd();
        return { ok, dupName: /already has that name/.test(dupName), n: __vault.list.length };
    });
    ck('adding typed words still works, and its name check still applies', r.ok && r.dupName && r.n === 3, JSON.stringify(r));
}

console.log('\n7. Reset Tool');
{
    const r = await page.evaluate(async () => {
        _eobHasWork = false; eob_init('forge'); showState('state-entropy');
        eob_setEntropyMode('mixed'); eob_addToPool('dice:4|', 40);
        await new Promise((res) => setTimeout(res, 400));
        const had = !!_eobPreviewDevice;
        eob_clearAll();
        return { had, gone: _eobPreviewDevice === null, hidden: document.getElementById('eob-preview').hidden };
    });
    ck('Reset Tool wipes the word preview and its device draw', r.had && r.gone && r.hidden, JSON.stringify(r));
}

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\nENTROPY → SEED VAULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
