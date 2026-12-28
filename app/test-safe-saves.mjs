/**
 * test-safe-saves.mjs — a failed read never erases what the vault holds, and
 * a failed save is never called saved.
 *
 * On simulated flash drives (flash-drive-sim.mjs), side by side:
 *   A. every read of a stored list fails for a while: the screens say so, and
 *      nothing saved meanwhile or afterwards drops what was stored;
 *   B. the vault takes no more files: notes, passphrases and 2FA accounts say
 *      "not saved", new or edited, and what was stored stays as it was.
 * Run (after `npm run build`):  node test-safe-saves.mjs
 */
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Drive, ROOT, browser, errors, sleep } from './flash-drive-sim.mjs';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra !== undefined && !cond) ? '  → ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 500) : ''}`); };
const MASTER = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const MOM = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const OTHER = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
const acct = (i) => ({ otpType: 'TOTP', issuer: 'Site' + i, account: 'me', secret: 'JBSWY3DPEHPK3PX' + 'ABCDE'[i], algorithm: 'SHA1', digits: 6, period: 30 * i, counter: null });
const wallet = (n) => ({ name: 'Wallet ' + n, descriptor: `wsh(sortedmulti(2,xpub${n}A/0/*,xpub${n}B/0/*))#abcdefgh`, added: '2026-12-01' });
const sig = (c) => [c.repeat(32), 'b'.repeat(32), 'c'.repeat(32)];
const status = (p) => p.evaluate(() => document.getElementById('boot-status').textContent.replace(/\s+/g, ' ').trim());

async function failedReads() {
  const A = new Drive('A'); await A.start(); const p = A.page;
  const disk = (f) => readFileSync(join(A.vault, f), 'utf8');
  try {
    ck('A: the OS says which list files exist', JSON.parse(readFileSync(join(A.signals, 'VAULT_FILES.json'), 'utf8')).files.length === 0);
    const filled = await p.evaluate(async ([m, mom, accts, w, s]) => {
      const os = window.SafeKeepOS;
      await os.restoreMasterSeed(m);
      return [(await os.saveSeedVault([{ name: 'Mom', mnemonic: mom, fingerprint: 'B8688DF1', added: '' }])).saved, (await os.save2fa(accts)).saved, (await os.saveSavedWallets([w])).saved,
        (await os.saveReceiveIndex({ 'wallet:one': 12, 'wallet:two': 5 })).saved, (await os.saveSignatureHistory([s])).saved, (await os.saveNote('Letter', '<p>important</p>')).saved];
    }, [MASTER, MOM, [acct(1), acct(2)], wallet(1), sig('a')]);
    ck('A: one of everything is saved', filled.every((x) => x === true), filled);
    await A.settle();
    ck('A: …and listed', JSON.parse(readFileSync(join(A.signals, 'VAULT_FILES.json'), 'utf8')).files.length === 5);
    // From the next load on, reads of the vault's lists and of the note fail while __bad is set.
    await p.addInitScript(() => {
      const f = window.fetch; window.__bad = true;
      window.fetch = function (u, o) { return window.__bad && /seed-vault|saved-wallets|receive-index|signature-history|2fa-backup|letter\.html/.test(String(u)) ? Promise.reject(new TypeError('Failed to fetch')) : f.call(window, u, o); };
    });
    await p.reload(); await A.ready();
    const bad = await p.evaluate(async ([other, a3, w2, s]) => {
      const os = window.SafeKeepOS, el = (id) => document.getElementById(id), o = {};
      showState('state-armory'); await sv_render();
      o.sv = [el('sv-list').innerText, el('sv-add-btn').disabled];
      o.svAdd = await _svAddSeed('Old', other);
      await tfa_init(); o.tfa = [el('tfa-vault-state').textContent, el('tfa-scan-status').textContent];
      o.tfaSave = await os.save2fa([a3]);
      await savedWallets_load(); _descRenderSavedWallets();
      o.wallets = el('desc-saved-list').textContent; o.walletSave = await os.saveSavedWallets([w2], []);
      o.receive = await os.saveReceiveIndex({ 'wallet:one': 1 });
      o.sigs = await os.saveSignatureHistory([s]);
      o.note = await os.loadNote('letter');
      showState('state-securenote'); await codex_open('letter');
      o.editor = [el('codex-title').value, _codexActiveSlug];
      return o;
    }, [OTHER, acct(3), wallet(2), sig('d')]);
    ck('A: Seed Vault says it couldn’t be read, and Add is off', /couldn’t be read/.test(bad.sv[0]) && bad.sv[1] === true, bad.sv);
    ck('A: …and an add is refused', /couldn’t be read/.test(bad.svAdd.error || ''), bad.svAdd);
    ck('A: 2FA says it couldn’t be read, not "empty"', /couldn’t be read/.test(bad.tfa[0]) && /haven’t been changed/.test(bad.tfa[1]), bad.tfa);
    ck('A: …and a save is refused', bad.tfaSave.saved === false && /read/.test(bad.tfaSave.error), bad.tfaSave);
    ck('A: saved wallets say so, and a save is refused', /couldn’t be read/.test(bad.wallets) && bad.walletSave.saved === false, [bad.wallets, bad.walletSave]);
    ck('A: receive positions and signature history aren’t replaced', bad.receive.saved === false && bad.sigs.saved === false, [bad.receive, bad.sigs]);
    ck('A: a note that can’t be read isn’t opened as a blank one', bad.note.readFailed === true && bad.note.found === false && bad.editor[0] === '' && bad.editor[1] === null, [bad.note, bad.editor]);
    ck('A: …and the screen says so', /couldn’t be read/.test(await status(p)), await status(p));
    // Reads work again.
    const good = await p.evaluate(async ([other, a3, w2, s]) => {
      window.__bad = false;
      const os = window.SafeKeepOS;
      await _svLoad(); await savedWallets_load(); await codex_open('letter');
      return { sv: await _svAddSeed('Old', other), tfa: await os.save2fa([a3]), w: await _savedWalletsStore(_savedWallets.concat([w2])),
        r: await os.saveReceiveIndex({ 'wallet:one': 1, 'wallet:three': 3 }), s: await os.saveSignatureHistory([s]), note: document.getElementById('codex-editor').innerHTML };
    }, [OTHER, acct(3), wallet(2), sig('d')]);
    await A.settle();
    ck('A: once it reads again, adding keeps what was there: Seed Vault', !good.sv.error && /Mom/.test(disk('seeds/seed-vault.json')) && /Old/.test(disk('seeds/seed-vault.json')), good.sv);
    ck('A: …2FA accounts, each with its own seconds per code', good.tfa.saved && JSON.parse(disk('twofa/2fa-backup.json')).accounts.map((a) => a.issuer + a.period).sort().join() === 'Site130,Site260,Site390', disk('twofa/2fa-backup.json'));
    ck('A: …saved wallets', good.w.saved && /Wallet 1/.test(disk('settings/saved-wallets.json')) && /Wallet 2/.test(disk('settings/saved-wallets.json')), good.w);
    const rec = JSON.parse(disk('settings/receive-index.json')).wallets;
    ck('A: …receive positions, which never go back', good.r.saved && rec['wallet:one'] === 12 && rec['wallet:two'] === 5 && rec['wallet:three'] === 3, rec);
    ck('A: …signature history', JSON.parse(disk('settings/signature-history.json')).sigs.length === 2);
    ck('A: the note opens again', good.note === '<p>important</p>', good.note);
    const stale = await p.evaluate(async () => { _svList = []; return window.SafeKeepOS.saveSeedVault([], [{ name: 'x', mnemonic: 'x', fingerprint: '00000000' }]); });
    ck('A: a change made to an out-of-date list is refused', stale.saved === false && stale.changed === true && /Mom/.test(disk('seeds/seed-vault.json')), stale);
  } finally { await A.stop(); }
}

async function failedWrites() {
  const B = new Drive('B'); await B.start(); const p = B.page;
  const list = (d) => (existsSync(join(B.vault, d)) ? readdirSync(join(B.vault, d)).filter((n) => !n.startsWith('.')) : []);
  try {
    const first = await p.evaluate(async ([m, a]) => {
      const os = window.SafeKeepOS; await os.restoreMasterSeed(m);
      return [(await os.savePassphrase('Savings', 'first-passphrase')).saved, (await os.saveNote('Diary', '<p>one</p>')).saved, (await os.save2fa([a])).saved];
    }, [MASTER, acct(1)]);
    ck('B: saves are confirmed while the vault takes files', first.every((x) => x === true), first);
    await B.settle();
    p.removeAllListeners('download'); p.on('download', (d) => d.cancel().catch(() => {}));
    // The three kinds wait up to 12 s each: run them side by side.
    const r = await p.evaluate(async (a) => {
      const os = window.SafeKeepOS;
      return Promise.all([os.savePassphrase('New one', 'second'), os.savePassphrase('Savings', 'changed'), os.saveNote('Letter', '<p>x</p>'), os.saveNote('Diary', '<p>two</p>'), os.save2fa([a])]);
    }, acct(2));
    ['a new passphrase', 'a changed passphrase', 'a new note', 'a changed note', 'a 2FA account'].forEach((n, i) => ck(`B: ${n} that didn’t reach the vault isn’t called saved`, r[i].saved === false && /confirm/.test(r[i].error), r[i]));
    const after = await p.evaluate(async () => { const os = window.SafeKeepOS; return [(await os.listNotes()).length, (await os.listPassphrases()).length, (await os.loadPassphrase('savings')).passphrase, (await os.loadNote('diary')).content, (await os.load2fa()).accounts.length]; });
    ck('B: the lists show only what is stored, unchanged', JSON.stringify(after) === JSON.stringify([1, 1, 'first-passphrase', '<p>one</p>', 1]), after);
    ck('B: …and so are the files', list('passphrases').join() === 'savings.json' && list('codex').join() === 'diary.html', [list('passphrases'), list('codex')]);
    // The screens, one after the other: what was typed stays.
    const typed = await p.evaluate(async () => {
      const el = (id) => document.getElementById(id), text = () => el('boot-status').textContent, out = [];
      showState('state-securenote'); codex_new(true); el('codex-title').value = 'Letter'; el('codex-editor').innerHTML = '<p>hello</p>';
      const saving = codex_save(); await new Promise((x) => setTimeout(x, 300)); codex_new(); out.push(text()); await saving;
      out.push(text(), el('codex-title').value, el('codex-editor').innerHTML, _codexActiveSlug);
      return out;
    });
    ck('B: Clear waits while a note is being saved', /still being saved/.test(typed[0]), typed);
    ck('B: the Notes screen says "Not saved" and keeps the text', /Not saved/.test(typed[1]) && typed[2] === 'Letter' && typed[3] === '<p>hello</p>' && typed[4] === null, typed);
    const pp = await p.evaluate(async () => {
      const el = (id) => document.getElementById(id);
      codex_new(true); showState('state-passphrase'); await new Promise((x) => setTimeout(x, 500)); cipher_new(true);
      el('cipher-nickname').value = 'New'; el('cipher-passphrase').value = 'typed'; cipher_onPassphraseInput(); el('cipher-confirm').value = 'typed'; cipher_onConfirmInput();
      const saving = cipher_save(); await new Promise((x) => setTimeout(x, 700)); const during = [el('cipher-save-btn').textContent, el('cipher-save-btn').disabled]; await saving;
      return [during, el('boot-status').textContent, el('cipher-passphrase').value, _cipherActiveSlug, el('cipher-save-btn').textContent.trim(), el('cipher-save-btn').disabled];
    });
    ck('B: the Passphrase Library shows "Saving...", then "Not saved", and keeps it', pp[0][0] === 'Saving...' && pp[0][1] && /Not saved/.test(pp[1]) && pp[2] === 'typed' && pp[3] === null && pp[4] !== 'Saving...' && pp[5] === false, pp);
  } finally { await B.stop(); }
}

try {
  await Promise.all([failedReads(), failedWrites()]);
  ck('no page errors', errors.length === 0, errors);
} finally {
  await browser.close(); rmSync(ROOT, { recursive: true, force: true });
}
console.log(`\ntest-safe-saves: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
