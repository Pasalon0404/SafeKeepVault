/**
 * test-session-state.mjs — what stays, and what must not, while the app runs.
 *   1. The Output Descriptor follows the passphrase wallet in use.
 *   2. After a seed change no tool shows the old seed's shares or child
 *      seeds; after "Load new temporary seed phrase" nothing of the old
 *      seed, passphrase or notes is left.
 *   3. Unsaved notes, passphrases and scanned 2FA accounts are not dropped
 *      without asking.
 *   4. A note's HTML can't run code, and keeps its formatting.
 *   5. Renaming: OK moves, Cancel keeps both.
 * The BUILT app in Chromium. Notes, passphrases and 2FA are kept in memory
 * here; test-backup-roundtrip.mjs does the same on real vault files.
 * Needs `npm run build` first and CHROMIUM_BINARY. Run: node test-session-state.mjs
 */
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }

let pass = 0, fail = 0;
const ck = (n, c, x) => { c ? pass++ : fail++; console.log(`  [${c ? 'PASS' : 'FAIL'}] ${n}${!c && x !== undefined ? '  → ' + JSON.stringify(x).slice(0, 500) : ''}`); };
const ONE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const TWO = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const errors = [];

async function open(hash = '') {
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  const t = { page, asked: [], answer: true };
  page.on('dialog', (d) => { t.asked.push(d.message()); (t.answer ? d.accept() : d.dismiss()).catch(() => {}); });
  await page.goto(app.href + hash);
  t.ready = () => page.waitForFunction(() => document.readyState === 'complete' && window.BtcMath && window.SeedSession && window.SafeKeepOS && window.SafeKeepOS.confirmSaved, null, { timeout: 30000 });
  await t.ready();
  await page.waitForTimeout(1200);
  t.seed = (m) => page.evaluate(async (m) => {
    const fp = (BtcMath.HDKey.fromMasterSeed(await BtcMath.bip39.mnemonicToSeed(m, '')).fingerprint >>> 0).toString(16).padStart(8, '0').toUpperCase();
    SeedSession.set({ type: 'seed', mnemonic: m, fingerprint: fp, label: 'Master Seed', wordCount: 12, default: true });
    pp_config._baseFingerprint = fp;
    transitionToDashboard({ mnemonic: m, fingerprint: fp });
    await new Promise((r) => setTimeout(r, 600));
  }, m);
  t.show = async (s) => { await page.evaluate((s) => showState('state-' + s), s); await page.waitForTimeout(500); };
  t.makeShares = async (tool) => {
    await t.show(tool);
    await page.evaluate((s) => [...document.querySelectorAll('#state-' + s + ' button')].find((b) => /^(Make|Create|Generate) .*Shares/i.test(b.innerText.trim()))?.click(), tool);
    await page.waitForTimeout(1500);
    return page.evaluate((s) => document.getElementById((s === 'seedxor' ? 'xor' : 's39') + '-flow').textContent.length > 100, tool);
  };
  return t;
}

async function descriptor() {
  const t = await open(), { page } = t;
  await t.seed(ONE);
  const make = async () => {
    await t.show('descriptor');
    return page.evaluate(async () => { desc_setMode('single'); await desc_generate(); return [(desc_state.currentDescriptor.match(/\[([0-9a-f]{8})/) || [])[1], document.getElementById('desc-passphrase').value, document.getElementById('desc-ms-passphrase').value]; });
  };
  const base = await make();
  await t.show('dashboard');
  const fp = await page.evaluate(() => _applySessionPassphrase('hello', 'x'));
  const pp = await make();
  ck('1. the descriptor is for the passphrase wallet in use', pp[0] === fp.toLowerCase() && pp[0] !== base[0] && pp[1] === 'hello' && pp[2] === 'hello', [base, pp, fp]);
  const record = async () => {
    await t.show('designer');
    return page.evaluate(async () => { wrec_clearForm(); await wrec_pullDescriptor(); return _wrecKeys.length + ':' + _wrecKeys.map((k) => (k.ppOn && k.pp) || '').join(); });
  };
  ck('…its Wallet Record holds that passphrase', (await record()) === '1:hello', await record());
  await page.evaluate(() => { document.getElementById('desc-passphrase').value = ''; desc_onPassphraseInput('desc-passphrase'); });
  await t.show('dashboard');
  ck('…emptying the box is respected until the wallet changes', (await make())[0] === base[0]);
  // A Wallet Record of that base wallet must not list the passphrase in use.
  ck('…and a Wallet Record of it leaves the passphrase out', (await record()) === '1:', await record());
  await t.show('dashboard'); await page.evaluate(() => dash_clearPassphrase());
  await t.show('descriptor');
  await page.evaluate(() => { for (const i of ['desc-passphrase', 'desc-passphrase-confirm']) document.getElementById(i).value = 'typed'; });
  await t.show('dashboard'); await t.seed(TWO);
  const two = await make();
  ck('…and a passphrase typed for one seed isn’t used with another', two[1] === '' && !!two[0] && two[0] !== base[0], two);
}

async function seedChange() {
  const t = await open(), { page } = t;
  await t.seed(ONE);
  const x = await t.makeShares('seedxor');
  await page.evaluate(() => _shardLockRelease());
  const s = await t.makeShares('slip39');
  await page.evaluate(() => _shardLockRelease());
  await t.show('bip85'); await page.evaluate(() => bip85_generate()); await page.waitForTimeout(700);
  const child = await page.evaluate(() => document.getElementById('bip85-result-grid').textContent.length > 20);
  await t.show('dashboard'); await t.seed(TWO);
  for (const k of ['seedxor', 'slip39', 'bip85']) await t.show(k);
  const after = await page.evaluate(() => [document.getElementById('xor-flow').textContent, document.getElementById('s39-flow').textContent,
    document.getElementById('bip85-result-grid').textContent, document.getElementById('bip85-output').style.display, document.querySelector('#bip85-master-grid .bip85-out-word').textContent, isShardLocked()]);
  ck('2. shares and child seeds were made for the first seed', x && s && child, [x, s, child]);
  ck('…and are gone once another seed is loaded', after[0] === '' && after[1] === '' && after[2] === '' && after[3] === 'none' && after[4] === 'zoo' && !after[5], after);
}

async function temporary() {
  const t = await open('#ephemeral=true'), { page } = t;
  await t.seed(ONE);
  for (const s of ['descriptor', 'armory', 'seedqr', 'bip85', 'seedxor', 'slip39']) await t.show(s);
  await t.show('bip85'); await page.evaluate(() => bip85_generate()); await page.waitForTimeout(500);
  await page.evaluate(() => _applySessionPassphrase('old-secret', 'x'));
  await t.show('descriptor');
  await page.evaluate(() => { document.getElementById('dash-pp-input').value = 'old-secret'; });
  await t.show('securenote');
  await page.evaluate(() => { document.getElementById('codex-editor').innerHTML = 'OLD NOTE'; });
  t.answer = false; await page.evaluate(() => ephemeralHotSwapSeed());
  ck('loading a new temporary seed asks about an unsaved note', t.asked.length === 1 && t.asked[0].includes('a note') && await page.evaluate(() => !!SeedSession.get()?.mnemonic), t.asked);
  t.answer = true;
  await Promise.all([page.waitForEvent('load'), page.evaluate(() => ephemeralHotSwapSeed()).catch(() => {})]);
  await t.ready(); await page.waitForTimeout(1000);
  const look = () => page.evaluate(() => {
    const all = document.body.textContent + [...document.querySelectorAll('input,textarea')].map((e) => e.value).join(' ') + JSON.stringify(sessionStorage);
    const cells = [...document.querySelectorAll('.bip85-out-word')].map((e) => e.textContent);
    return { pp: all.includes('old-secret'), note: all.includes('OLD NOTE'), words: cells.filter((w) => ['legal', 'winner', 'sausage'].includes(w)).length,
      welcome: !!document.getElementById('state-welcome').offsetParent, title: document.querySelector('.welcome-message h2').textContent,
      temp: isAmnesiaMode(), seed: !!SeedSession.get()?.mnemonic, applied: !!pp_config._passphraseActive };
  });
  const a = await look();
  ck('…then nothing of the old one is left, still in a Temporary Session', !a.pp && !a.note && !a.words && a.welcome && a.title === 'Temporary Session' && a.temp && !a.seed && !a.applied, a);
  await t.seed(TWO);
  for (const s of ['descriptor', 'armory', 'bip85', 'seedxor', 'securenote']) await t.show(s);
  const b = await look();
  ck('…nor after the next seed is loaded and the tools are opened', !b.pp && !b.note && !b.words && b.temp && b.seed, b);
}

async function unsaved() {
  const t = await open(), { page } = t;
  await t.seed(ONE);
  await page.evaluate(async () => {   // a vault kept in memory
    const os = window.SafeKeepOS, mem = { note: new Map(), passphrase: new Map() }, fa = [];
    const slug = (n) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-'), del = (k) => async (s) => ({ deleted: mem[k].delete(s) });
    Object.assign(os, {
      saveNote: async (n, c) => { mem.note.set(slug(n), { title: n, content: c }); return { saved: true, slug: slug(n) }; },
      savePassphrase: async (n, p) => { mem.passphrase.set(slug(n), { nickname: n, passphrase: p, masked: '***' }); return { saved: true, slug: slug(n) }; },
      listNotes: async () => [...mem.note].map(([s, v]) => ({ slug: s, title: v.title })), listPassphrases: async () => [...mem.passphrase].map(([s, v]) => ({ slug: s, nickname: v.nickname, masked: '***' })),
      loadNote: async (s) => mem.note.has(s) ? { found: true, slug: s, ...mem.note.get(s) } : { found: false }, loadPassphrase: async (s) => mem.passphrase.has(s) ? { found: true, slug: s, ...mem.passphrase.get(s) } : { found: false },
      deleteNote: del('note'), deletePassphrase: del('passphrase'), confirmSaved: async () => true,
      findSavedName: async (k, n) => mem[k].has(slug(n)) ? slug(n) : null,
      load2fa: async () => ({ accounts: fa.map((a) => ({ ...a })) }), save2fa: async (l) => { fa.splice(0, fa.length, ...l); return { saved: true, total: l.length }; },
      delete2fa: async (a) => { const i = fa.findIndex((x) => x.secret === a.secret); if (i >= 0) fa.splice(i, 1); return { deleted: i >= 0 }; }
    });
    await os.saveNote('One', '<p>one</p>'); await os.saveNote('Two', '<p>two</p>'); await os.savePassphrase('PP', 'secret words');
  });
  const ask = async (answer, fn, arg) => { t.asked = []; t.answer = answer; const r = await page.evaluate(fn, arg); await page.waitForTimeout(300); return r; };
  const ed = () => page.evaluate(() => [document.getElementById('codex-title').value, document.getElementById('codex-editor').innerHTML]);
  const type = () => page.evaluate(() => { document.getElementById('codex-editor').innerHTML += 'EDIT'; });

  await t.show('securenote');
  await ask(true, () => codex_open('one'));
  await ask(true, () => codex_open('two')); await ask(true, () => codex_open('one'));
  ck('3. an unchanged note closes without a question', t.asked.length === 0 && (await ed())[0] === 'One', t.asked);
  await type();
  await ask(false, () => codex_open('two'));
  ck('an edited note asks before another is opened; Cancel keeps it', t.asked.length === 1 && (await ed())[1].includes('EDIT'), t.asked);
  await ask(false, () => codex_new());
  ck('…and before Clear / New', t.asked.length === 1 && (await ed())[1].includes('EDIT'), t.asked);
  await t.show('dashboard'); await t.seed(TWO); await t.show('securenote');
  ck('…and it survives leaving the page and switching seeds', (await ed())[1].includes('EDIT'));
  await ask(false, () => vaultLock());
  ck('…and Lock asks', t.asked.length === 1 && t.asked[0].includes('a note') && await page.evaluate(() => !!SeedSession.get()?.mnemonic), t.asked);
  await ask(false, () => skui_confirmPowerOff());
  ck('…and Power Off asks', t.asked.length === 1 && (await ed())[1].includes('EDIT'), t.asked);
  await ask(true, () => codex_save());
  await ask(true, () => codex_open('two'));
  ck('…and after saving there is no question', t.asked.length === 0 && (await ed())[0] === 'Two', t.asked);

  // 5. renaming
  await page.evaluate(() => { document.getElementById('codex-title').value = 'Second'; });
  await ask(false, () => codex_save());
  ck('5. renaming a note: Cancel keeps both', t.asked.length === 1 && (await page.evaluate(async () => (await SafeKeepOS.listNotes()).map((n) => n.title))).join() === 'One,Two,Second', t.asked);
  await page.evaluate(() => { document.getElementById('codex-title').value = 'Third'; });
  await ask(true, () => codex_save());
  ck('…and OK moves it', (await page.evaluate(async () => (await SafeKeepOS.listNotes()).map((n) => n.title))).join() === 'One,Two,Third');

  // 4. a note from someone else
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const safe = await ask(true, async (png) => {
    window.hit = 0;
    await SafeKeepOS.saveNote('Bad', '<p style="text-align:center;background-image:url(file:///x)" onclick="hit=1">Hi <b>bold</b> <img src=x onerror="hit=1"><img src="' + png + '"><svg onload="hit=1"></svg><script>hit=1<\/script>' +
      '<a href="javascript:hit=1">js</a><a href="https://example.com/a">link</a></p><iframe srcdoc="<script>parent.hit=1<\/script>"></iframe><math><mtext><table><mglyph><style><img src=x onerror="hit=1"></style></table></math>');
    await codex_open('bad'); await new Promise((r) => setTimeout(r, 500));
    return [window.hit, document.getElementById('codex-editor').innerHTML];
  }, png);
  ck('4. a note’s HTML can’t run code', safe[0] === 0 && !/script|onerror|onclick|onload|iframe|svg|javascript|url\(/i.test(safe[1]), safe);
  ck('…and keeps its text, formatting, pictures and web addresses', safe[1].includes('<b>bold</b>') && safe[1].includes('text-align: center') && safe[1].includes(png) && safe[1].includes('https://example.com/a'), safe);
  await ask(true, async () => { await SafeKeepOS.saveNote('Slug', 'x'); const l = SafeKeepOS.listNotes; SafeKeepOS.listNotes = async () => [{ slug: 'a"onmouseover="hit=1"b', title: 'q' }]; await codex_refreshArchive(); SafeKeepOS.listNotes = l; });
  ck('…nor can its file name', await page.evaluate(() => !document.querySelector('#codex-archive-list [onmouseover]') && !!document.querySelector('#codex-archive-list button')));

  // passphrases
  await t.show('passphrase');
  const cip = () => page.evaluate(() => [document.getElementById('cipher-passphrase').value, !!document.getElementById('state-passphrase').offsetParent, document.getElementById('cipher-save-btn').disabled]);
  await page.evaluate(() => { pp_config.lastPassphrase = 'gen words'; cipher_useGenerated(); });
  await ask(false, () => showState('state-dashboard'));
  ck('leaving with an unsaved passphrase asks; Cancel stays', t.asked.length === 1 && (await cip())[0] === 'gen words' && (await cip())[1], t.asked);
  await ask(true, () => showState('state-passphrase'));
  ck('…opening the same page again doesn’t clear it', t.asked.length === 0 && (await cip())[0] === 'gen words');
  await ask(true, () => showState('state-dashboard')); await t.show('passphrase');
  ck('…and OK leaves', (await cip())[0] === '');
  await ask(true, () => cipher_open('pp'));
  const before = (await cip())[2];
  await page.fill('#cipher-nickname', 'PP2');
  ck('changing only the nickname enables Save', before === true && (await cip())[2] === false);
  await ask(true, () => cipher_save());
  ck('…which renames it', t.asked.length === 1 && t.asked[0].startsWith('Rename') && (await page.evaluate(async () => (await SafeKeepOS.listPassphrases()).map((n) => n.nickname))).join() === 'PP2', t.asked);
  await ask(true, () => showState('state-dashboard'));
  ck('…and leaving afterwards doesn’t ask', t.asked.length === 0, t.asked);

  // 2FA
  const accounts = () => page.evaluate(() => _tfaAccounts.map((a) => a.issuer + (a.committed ? '' : '*')).join());
  const scan = (n, s) => page.evaluate(([n, s]) => tfa_onScan(`otpauth://totp/${n}:me?secret=${s}&issuer=${n}`), [n, s]);
  await t.show('2fa'); await page.evaluate(() => tfa_init());
  await scan('AA', 'JBSWY3DPEHPK3PXP');
  await t.show('dashboard'); await t.show('2fa'); await page.evaluate(() => tfa_init());
  ck('scanned 2FA accounts are still there after leaving the page', await accounts() === 'AA*', await accounts());
  // An account scanned while a save runs is not part of it.
  await page.evaluate(() => { const real = SafeKeepOS.save2fa; window.__sent = null; SafeKeepOS.save2fa = async (l) => { SafeKeepOS.save2fa = real; await new Promise((r) => { window.__go = r; }); window.__sent = l.length; return real(l); }; window.__saving = tfa_save(); });
  await scan('BB', 'GEZDGNBVGY3TQOJQ');
  await page.evaluate(() => { window.__go(); return window.__saving; });
  ck('an account scanned during a save stays unsaved, and it says so', await accounts() === 'AA,BB*' && await page.evaluate(() => window.__sent === 1 && /1 scanned since then isn’t saved yet/.test(document.getElementById('tfa-scan-status').textContent) && !document.getElementById('tfa-save-btn').disabled), await accounts());
  await ask(false, () => tfa_clear());
  ck('Clear Unsaved asks', t.asked.length === 1 && await accounts() === 'AA,BB*', [t.asked, await accounts()]);
  await ask(true, () => tfa_clear());
  ck('…and keeps the saved ones', await accounts() === 'AA', await accounts());
  await ask(false, () => tfa_delete(0));
  ck('deleting a saved account asks', t.asked.length === 1 && await accounts() === 'AA', t.asked);
  await ask(true, () => tfa_delete(0)); await page.evaluate(() => tfa_init());
  ck('…and OK deletes it', await accounts() === '', await accounts());
  await scan('AA', 'JBSWY3DPEHPK3PXP');
  ck('…after which its QR code can be scanned again', await accounts() === 'AA*', await accounts());
}

try {
  await Promise.all([descriptor(), seedChange(), temporary(), unsaved()].map((p) => p.catch((e) => ck('ran to the end', false, e.message))));
  ck('no page errors', errors.length === 0, errors);
} finally { await browser.close(); }
console.log(`\ntest-session-state: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
