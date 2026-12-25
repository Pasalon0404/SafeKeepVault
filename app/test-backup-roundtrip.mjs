/**
 * test-backup-roundtrip.mjs — does everything in the vault survive an
 * Encrypted Backup and a Restore?
 *
 * The BUILT app in Chromium, with the real watchers from safekeep-boot.sh
 * and real .7z files, on two temporary vaults ("flash drive A" and "B"):
 *   1. A is filled through the app with one of everything it stores;
 *   2. a full backup is made, then restored on B, which already holds other
 *      data and other Device Options, with the app's own Restore button;
 *   3. every item is compared through the app, after the reload and again
 *      after a restart, and every file byte for byte;
 *   4. the vault still saves after the restore;
 *   5. names that make the same file name ("C" and "C++", or Japanese
 *      ones) never replace each other, also when the list can't be read;
 *   6. deleted items are really gone: from the list after a restart and
 *      from the vault's files, which are what a backup holds; so are the
 *      old names of renamed notes and passphrases
 *      (5 and 6 run side by side, on B and A).
 * A new kind of file in the vault that this test doesn't fill fails check
 * "covers every vault file", so it can't be forgotten.
 *
 * Only the paths are changed (the vault, the signals folder, the helpers).
 * Needs `npm run build` first, python3, 7z and CHROMIUM_BINARY.
 * Run:  node test-backup-roundtrip.mjs
 */
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync, openSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OS = join(HERE, '..', 'usbbootdrive');
let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra !== undefined && !cond) ? '  → ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 500) : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (spawnSync('7z', ['i'], { stdio: 'ignore' }).status !== 0) { console.log('  SKIP all cases (install p7zip-full)'); process.exit(0); }
const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }

const BOOT = readFileSync(join(OS, 'safekeep-boot.sh'), 'utf8');
const cut = (from, to) => { const a = BOOT.indexOf(from), b = BOOT.indexOf(to, a); if (a < 0 || b < 0) throw new Error('safekeep-boot.sh changed: ' + from); return BOOT.slice(a, b); };
const ROOT = mkdtempSync(join(tmpdir(), 'sk-roundtrip-'));
const USB = join(ROOT, 'transfer'); mkdirSync(USB);
const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const errors = [];

class Drive {
  constructor(name) {
    this.dir = join(ROOT, name); this.vault = join(this.dir, 'vault'); this.signals = join(this.dir, 'signals'); this.data = join(this.dir, 'data');
    for (const d of ['seeds', 'twofa', 'documents', 'settings']) mkdirSync(join(this.vault, d), { recursive: true });
    mkdirSync(this.signals); mkdirSync(this.data);
    this.procs = [];
  }
  bash(name, body) {
    const f = join(this.dir, name + '.sh');
    writeFileSync(f, `VAULT_MOUNT='${this.vault}'\nDATA_MOUNT='${this.data}'\nSIGNAL_DIR='${this.signals}'\nSEED_DIR="$VAULT_MOUNT/seeds"\nCHROMIUM_DOWNLOAD_DIR="$SEED_DIR"\nEPHEMERAL_MODE=0\nTRANSFER_MOUNT='${USB}'\n` +
      `find_transfer_drive() { echo '${USB}'; }\nsudo() { "$@"; }\nmountpoint() { return 0; }\nexport SAFEKEEP_FLASH_FAKE_DIR=/nonexistent PYTHONDONTWRITEBYTECODE=1\n` +
      body.replaceAll('/usr/local/lib/safekeep/', OS + '/').replaceAll('/tmp/safekeep-signals', this.signals).replaceAll('/tmp/', this.dir + '/tmp-'));
    return f;
  }
  /** Start the "flash drive": what safekeep-boot.sh does, then the app. */
  async start() {
    writeFileSync(join(this.vault, 'seeds', '.vault-sentinel.json'), JSON.stringify({ uuid: 'vault-' + this.dir.slice(-1), ts: Date.now() }));
    const log = openSync(join(this.dir, 'log'), 'a');
    spawnSync('bash', [this.bash('boot', cut('    _skb_removals() {', '    SIGNAL_DIR="/tmp/safekeep-signals"').replace('while mountpoint', 'while false && mountpoint'))], { stdio: ['ignore', log, log] });
    this.proc = spawn('bash', [this.bash('watchers', cut('    _skb_removals() {', '    CODEX_INDEX_DIR="$VAULT_MOUNT/codex"') + cut('    RELIQUARY_TRIGGER="$SEED_DIR', '    RESTORE_WATCHER_PID=$!') + '\nwait\n')], { stdio: ['ignore', log, log], detached: true });
    this.ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
    await this.ctx.addInitScript(([v, s, usb]) => {
      const map = (u) => typeof u !== 'string' ? u : u.replace('file:///media/.safekeep-vault', 'file://' + v).replace('file:///tmp/safekeep-signals', 'file://' + s).replace('file:///media/safekeep-transfer', 'file://' + usb);
      const f = window.fetch; window.fetch = function (u, o) { return f.call(this, map(u), o); };
      const x = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (m, u, ...r) { return x.call(this, m, map(u), ...r); };
    }, [this.vault, this.signals, USB]);
    this.page = await this.ctx.newPage();
    this.page.on('pageerror', (e) => errors.push(e.message));
    this.asked = []; this.answer = true;
    this.page.on('dialog', (d) => { this.asked.push(d.message()); (this.answer ? d.accept() : d.dismiss()).catch(() => {}); });
    this.page.on('download', async (d) => { try { await d.saveAs(join(this.vault, 'seeds', d.suggestedFilename())); } catch (e) { errors.push('download: ' + e.message); } });
    await this.page.goto(app.href);
    await this.ready();
  }
  async ready() {
    await this.page.waitForFunction(() => window.SafeKeepOS && window.SafeKeepOS.loadSeedVault && typeof rlq_commit === 'function' && document.readyState === 'complete', null, { timeout: 30000 });
    await this.page.evaluate(() => window.SafeKeepOS.isVaultMounted());
    await sleep(1500);
  }
  async stop() {
    if (this.ctx) await this.ctx.close();
    if (this.proc) { try { process.kill(-this.proc.pid, 'SIGTERM'); } catch { /* gone */ } }
    this.ctx = this.proc = null;
  }
  async restart() { await this.stop(); await this.start(); }
  /** Wait until no request is left and the watchers have settled. */
  async settle() {
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      if (!readdirSync(join(this.vault, 'seeds')).some((n) => !n.startsWith('.') && !['master-seed.json', 'seed-vault.json'].includes(n) && statSync(join(this.vault, 'seeds', n)).size > 0)) break;
    }
    await sleep(2500);
  }
  files() {
    const out = {}, walk = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) { const p = join(d, n.name); n.isDirectory() ? walk(p) : (out[relative(this.vault, p)] = readFileSync(p, 'latin1')); } };
    walk(this.vault); return out;
  }
  /** Everything, read back the way the app's screens do. */
  read() {
    return this.page.evaluate(async () => {
      const os = window.SafeKeepOS, o = {};
      o.notes = [];
      for (const n of await os.listNotes()) { const l = await os.loadNote(n.slug); o.notes.push([n.title, l && l.content]); }
      o.passphrases = [];
      for (const p of await os.listPassphrases()) { const l = await os.loadPassphrase(p.slug); o.passphrases.push([p.nickname, l && l.passphrase]); }
      o.twofa = (await os.load2fa()).accounts;
      const docs = (await os.listDocuments()).documents || [];
      o.documents = [];
      for (const d of docs) { const r = await os.readDocument(d.id); const b = r && (r.bytes || r.data || r); o.documents.push([d.name, d.size, b && b.length ? Array.from(b.slice(0, 40)) : null]); }
      o.wallets = await os.loadSavedWallets(); o.receive = await os.loadReceiveIndex(); o.signatures = await os.loadSignatureHistory();
      o.seedVault = await os.loadSeedVault();
      const c = await os.coldcardGetPairing(), t = await os.trezorGetPairing(); o.coldcard = c; o.trezor = t;
      o.options = _rlqCollectAppSettings();
      try { o.master = (await (await fetch('file:///media/.safekeep-vault/seeds/master-seed.json')).json()).mnemonic; } catch (e) { o.master = null; }
      for (const k of ['notes', 'passphrases', 'documents']) o[k].sort((a, b) => a[0] < b[0] ? -1 : 1);
      return o;
    });
  }
  backup(items, pw) { return this.page.evaluate(([i, p]) => window.SafeKeepOS.createReliquary(i, p, null, { seedVault: true }), [items, pw]); }
}

const MASTER = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
const MOM = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const PW = 'orbit-velvet-canyon-9472-maple-thunder';
const ALL = ['codex', 'documents', 'settings', 'cipher', 'twofa', 'seed'];
const OPTIONS = { safekeepTheme: 'light', safekeepUiScale: '1.25', safekeepUiAudio: '{"enabled":false,"volume":0.3}', safekeepIdleTimers: '{"displaySleepMinutes":7,"autoLockMinutes":11,"autoOffMinutes":45}',
  safekeepSeedQrSize: '104.3', safekeepBrightness: '70', safekeepSeedQrPrint: '{"size":50}', safekeepPsbtWallet: 'sparrow' };
const A = new Drive('A'), B = new Drive('B');
try {
  console.log('1. Fill flash drive A through the app');
  await A.start();
  const filled = await A.page.evaluate(async ([master, mom, options]) => {
    const os = window.SafeKeepOS, r = {}, h = (c) => c.repeat(32);
    r.master = !!(await os.restoreMasterSeed(master));
    r.note = (await os.saveNote('Letter to family', '<p>Café ✓ <b>bold</b></p>')).saved;
    r.msNote = (await os.saveNote('Master seed info', '<p>where the paper is</p>')).saved;
    r.note2 = (await os.saveNote('Second note', '<p>two</p>')).saved;
    // Different names, same file name (CLASH below).
    const long = 'x'.repeat(80);
    const names = ['C', 'C++', '日記', '手紙', long + ' one', long + ' two'];
    await Promise.all([
      (async () => { for (const t of names) r['note ' + t] = (await os.saveNote(t, '<p>note ' + t + '</p>')).saved; })(),
      (async () => { for (const t of names) r['pp ' + t] = (await os.savePassphrase(t, 'pp ' + t)).saved; })(),
    ]);
    await new Promise((x) => setTimeout(x, 500));
    r.pp = (await os.savePassphrase('Vacation', 'correct "horse" \\ é')).saved;
    r.ppMs = (await os.savePassphrase('Master Seed', 'river')).saved;
    r.twofa = (await os.save2fa([{ issuer: 'Example', account: 'me', name: 'me', secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30, type: 'totp' }])).saved;
    r.doc = await os.saveDocument('Will & notes.txt', new TextEncoder().encode('My will.\nLine two é\n'));
    r.wallets = (await os.saveSavedWallets([{ name: 'Family 2-of-3', descriptor: 'wsh(sortedmulti(2,xpubA/0/*,xpubB/0/*))#abcdefgh', added: '2026-12-01' }])).saved;
    r.receive = (await os.saveReceiveIndex({ 'wallet:73c5da0a': 12 })).saved;
    r.sigs = (await os.saveSignatureHistory([[h('a'), h('b'), h('c')]])).saved;
    r.sv = (await os.saveSeedVault([{ name: 'Mom', mnemonic: mom, fingerprint: 'B8688DF1', added: '2026-12-01' }])).saved;
    for (const k in options) localStorage.setItem(k, options[k]);
    return r;
  }, [MASTER, MOM, OPTIONS]);
  ck('the app says each item was saved', Object.values(filled).every((v) => v === true || (v && (v.ok || v.saved))), filled);
  writeFileSync(join(A.vault, 'settings', 'coldcard-pairing.json'), JSON.stringify({ version: 1, xfp: '0f056943', xpub: 'xpubCC', serial: 'CC1', label: 'My Coldcard' }));
  writeFileSync(join(A.vault, 'settings', 'trezor-pairing.json'), JSON.stringify({ version: 1, xfp: '73c5da0a', xpub: 'xpubTZ', device_id: 'TZ1', label: 'My Trezor' }));
  await sleep(5000); await A.settle();
  const a = await A.read(), aFiles = A.files();
  ck('…and reads each one back', a.master === MASTER && a.notes.length === 9 && a.passphrases.length === 8 && a.twofa.length === 1 && a.documents.length === 1 && a.wallets.length === 1
    && Object.keys(a.receive).length === 1 && a.signatures.length === 1 && a.seedVault.length === 1 && a.coldcard && a.trezor && Object.keys(OPTIONS).every((k) => a.options[k] === OPTIONS[k]), a);
  const CLASH = ['C', 'C++', '日記', '手紙', 'x'.repeat(80) + ' one', 'x'.repeat(80) + ' two'];
  const get = (list, name) => (list.find((x) => x[0] === name) || [])[1];
  ck('names that make the same file name are kept apart', CLASH.every((t) => get(a.notes, t) === `<p>note ${t}</p>` && get(a.passphrases, t) === 'pp ' + t), [a.notes, a.passphrases]);
  // Every path under $VAULT_MOUNT/settings and seeds that safekeep-boot.sh stores must be in the filled vault.
  const named = [...new Set([...BOOT.matchAll(/\$VAULT_MOUNT\/((?:settings|seeds)\/[a-z0-9-]+\.json)/g)].map((m) => m[1]))].filter((f) => f !== 'settings/seed-storage.json');
  ck('covers every vault file safekeep-boot.sh names (seed-storage.json aside: it means "no seed here")', named.length >= 8 && named.every((f) => f in aFiles), named.filter((f) => !(f in aFiles)));

  console.log('2. Back up A, restore on B');
  const bk = await A.backup(ALL, PW);
  ck('the backup is made', bk.created && existsSync(join(USB, bk.filename)), bk);
  await A.settle();
  await B.start();
  await B.page.evaluate(async (other) => {
    await window.SafeKeepOS.restoreMasterSeed(other);
    await window.SafeKeepOS.saveNote('Only on B', '<p>b</p>');
    localStorage.setItem('safekeepTheme', 'dark'); localStorage.setItem('safekeepUiScale', '1');
  }, OTHER);
  await sleep(5000); await B.settle();
  const reloaded = B.page.waitForEvent('load', { timeout: 60000 }).then(() => true, () => false);
  const insp = await B.page.evaluate(async ([f, p]) => {
    const s = document.getElementById('rlq-restore-filename');
    if (s.tagName === 'SELECT') s.add(new Option(f, f)); s.value = f;
    document.getElementById('rlq-restore-password').value = p;
    await rlq_unlock();
    const r = Object.assign({ shown: document.getElementById('rlq-manifest-display').innerText }, _rlqLastManifest);
    rlq_commit();
    return r;
  }, [bk.filename, PW]);
  ck('it unlocks, and Restore Backup finishes with a reload', insp && insp.settings && insp.seed && await reloaded, insp);
  ck('the list shown first has 2FA and the Seed Vault', /✓ 2FA Accounts \(1 account\)/.test(insp.shown) && new RegExp(`✓ Seed Vault \\(${a.seedVault.length} seed`).test(insp.shown), insp.shown);
  await B.ready(); await sleep(8000); await B.settle();

  const LABELS = { master: 'the master seed', seedVault: 'the Seed Vault', notes: 'notes', passphrases: 'passphrases', twofa: '2FA codes', documents: 'documents', wallets: 'saved wallets', receive: 'receive address positions',
    signatures: 'signature history', coldcard: 'the COLDCARD pairing', trezor: 'the Trezor pairing' };
  const compare = (when, b) => {
    console.log(when);
    for (const k in LABELS) ck(LABELS[k], JSON.stringify(b[k]) === JSON.stringify(a[k]), { want: a[k], got: b[k] });
    for (const k in OPTIONS) ck('Device Options: ' + k, b.options[k] === a.options[k], { want: a.options[k], got: b.options[k] });
  };
  compare('3a. After the restore', await B.read());
  const bFiles = B.files();
  const skip = /^(\.|seeds\/\.|settings\/device-settings\.json$|documents\/\.documents-index\.json$)/;
  const diff = [...new Set([...Object.keys(aFiles), ...Object.keys(bFiles)])].filter((f) => !skip.test(f) && aFiles[f] !== bFiles[f] && (aFiles[f] || bFiles[f]));
  ck('every file is the same, byte for byte, and nothing of B is left', diff.length === 0, diff);
  ck('the Auto-Off time for the unlock prompt matches too', existsSync(join(B.data, 'auto-off-minutes')) && readFileSync(join(B.data, 'auto-off-minutes'), 'utf8').trim() === '45');
  const sv = await B.page.evaluate(() => window.SafeKeepOS.saveNote('Written after the restore', '<p>ok</p>'));
  await B.settle();
  ck('4. a note can be saved without a restart', sv.saved && existsSync(join(B.vault, 'codex', 'written-after-the-restore.html')), sv);
  await B.restart();
  const again = await B.read();
  again.notes = again.notes.filter((n) => n[0] !== 'Written after the restore');
  compare('3b. After a restart', again);

  console.log('5. Same file name, different names; 6. Deleted items are gone');
  await Promise.all([(async () => {
  await B.page.evaluate(async () => {
    await window.SafeKeepOS.saveNote('手紙', '<p>changed</p>'); await window.SafeKeepOS.savePassphrase('C++', 'changed');
  });
  await B.settle();
  let c = await B.read();
  ck('saving one again updates it, and adds none', get(c.notes, '手紙') === '<p>changed</p>' && get(c.passphrases, 'C++') === 'changed'
    && c.notes.length === 10 && c.passphrases.length === 8, [c.notes, c.passphrases]);
  ck('…and leaves the others', get(c.notes, '日記') === '<p>note 日記</p>' && get(c.passphrases, 'C') === 'pp C');
  // The screens ask before a new entry replaces one with the same name.
  const screen = (kind, name, text, open) => B.page.evaluate(async ([k, n, t, o]) => {
    const el = (id) => document.getElementById(id), note = k === 'note';
    (note ? codex_new : cipher_new)(true);   // drop what the last step typed, without being asked
    if (o) await (note ? codex_open : cipher_open)(o);
    if (note) { el('codex-title').value = n; el('codex-editor').innerHTML = t; await codex_save(); }
    else { el('cipher-nickname').value = n; el('cipher-passphrase').value = el('cipher-confirm').value = t; await cipher_save(); }
  }, [kind, name, text, open || '']);
  const now = (kind, name) => B.page.evaluate(async ([k, n]) => {
    const os = window.SafeKeepOS, s = await os.findSavedName(k, n);
    return !s ? null : k === 'note' ? (await os.loadNote(s)).content : (await os.loadPassphrase(s)).passphrase;
  }, [kind, name]);
  for (const kind of ['note', 'passphrase']) {
    const old = await now(kind, 'C');
    B.asked = []; B.answer = false;
    await screen(kind, 'C', 'mistake'); await B.settle();
    ck(`a new ${kind} with a name in use asks first; Cancel keeps the old one`, B.asked.length === 1 && B.asked[0].includes('"C". Replace it?') && old && await now(kind, 'C') === old, [B.asked, old]);
    await screen(kind, 'C', 'mistake', await B.page.evaluate((k) => window.SafeKeepOS.findSavedName(k, 'C++'), kind)); await B.settle();
    ck('…also when another one is renamed to it', B.asked.length === 2 && await now(kind, 'C') === old, B.asked);
    B.answer = true;
    await screen(kind, 'C', 'replaced'); await B.settle();
    ck('…and OK replaces it', B.asked.length === 3 && await now(kind, 'C') === 'replaced', B.asked);
    await screen(kind, 'C', old, 'c'); await B.settle();
    ck('…but saving the one that is open doesn\'t ask', B.asked.length === 3 && await now(kind, 'C') === old, B.asked);
  }
  B.asked = []; B.answer = false;
  const cc = await B.page.evaluate(async () => {
    const el = (id) => document.getElementById(id); let sent = 0;
    window.SafeKeepOS.coldcardSendPassphrase = async () => { sent++; return { ok: false, error: 'test' }; };
    await ccpp_setSource('type');
    el('ccpp-pass').value = el('ccpp-pass2').value = 'other'; el('ccpp-save').checked = true; el('ccpp-nick').value = 'C';
    await ccpp_send(); const first = [sent, el('ccpp-send').disabled];
    el('ccpp-nick').value = 'Not used yet'; await ccpp_send();
    return [first, sent];
  });
  ck('sending a passphrase to a COLDCARD asks before anything is sent', B.asked.length === 1 && JSON.stringify(cc) === '[[0,false],1]', [B.asked, cc]);
  B.answer = true;
  for (const f of ['codex/.codex-index.json', 'passphrases/.passphrase-index.json']) writeFileSync(join(B.vault, f), '[broken');
  await B.page.reload(); await B.ready();
  await B.page.evaluate(async () => { await window.SafeKeepOS.saveNote('C#', '<p>sharp</p>'); await window.SafeKeepOS.savePassphrase('C#', 'sharp'); });
  await B.settle(); await B.restart(); c = await B.read();
  ck('a new one replaces nothing when the list was unreadable', get(c.notes, 'C#') === '<p>sharp</p>' && get(c.passphrases, 'C#') === 'sharp'
    && get(c.notes, 'C') === '<p>note C</p>' && get(c.passphrases, 'C++') === 'changed' && c.notes.length === 11 && c.passphrases.length === 9, [c.notes, c.passphrases]);

  })(), (async () => {
  await A.restart();
  await A.page.evaluate(async () => {
    const os = window.SafeKeepOS;
    await os.deletePassphrase('vacation'); await new Promise((r) => setTimeout(r, 800));
    await os.deleteNote('second-note'); await new Promise((r) => setTimeout(r, 800));
    await os.saveSeedVault([]);
    for (const d of (await os.listDocuments()).documents) await os.deleteDocument(d.id);
  });
  await A.settle();
  // Renaming on the screens, and deleting one 2FA account.
  A.asked = []; A.answer = true;
  const ren = await A.page.evaluate(async () => {
    const os = window.SafeKeepOS, el = (id) => document.getElementById(id), out = {};
    const n = (await os.listNotes())[0], p = (await os.listPassphrases())[0];
    out.old = [n.title, p.nickname, (await os.loadNote(n.slug)).content, (await os.loadPassphrase(p.slug)).passphrase];
    await codex_open(n.slug); el('codex-title').value = 'Renamed note'; await codex_save();
    await cipher_open(p.slug); el('cipher-nickname').value = 'Renamed passphrase'; cipher_onNicknameInput(); await cipher_save();
    await os.save2fa([{ issuer: 'Two', account: 'b', secret: 'GEZDGNBVGY3TQOJQ' }]);
    await tfa_init(); await tfa_delete(_tfaAccounts.findIndex((a) => a.secret === 'JBSWY3DPEHPK3PXP'));
    return out;
  });
  const askedRename = A.asked;
  await A.settle(); await A.restart();
  const d = await A.read(), left = Object.entries(A.files());
  ck('renaming asks, and the old name is gone after a restart', askedRename.filter((q) => q.startsWith('Rename the ')).length === 2
    && get(d.notes, 'Renamed note') === ren.old[2] && get(d.passphrases, 'Renamed passphrase') === ren.old[3]
    && get(d.notes, ren.old[0]) === undefined && get(d.passphrases, ren.old[1]) === undefined, [askedRename, ren, d.notes, d.passphrases]);
  ck('a deleted 2FA account is gone, and the other one stays', d.twofa.length === 1 && d.twofa[0].issuer === 'Two' && !left.some(([, t]) => t.includes('JBSWY3DPEHPK3PXP')), d.twofa);
  ck('a deleted passphrase stays deleted after a restart', d.passphrases.length === 7, d.passphrases);
  ck('…and is in no file of the vault', !left.some(([, t]) => t.includes('horse')), left.filter(([, t]) => t.includes('horse')).map((x) => x[0]));
  ck('a deleted note stays deleted after a restart', d.notes.length === 8, d.notes);
  ck('…and its text is in no file of the vault', !left.some(([, t]) => t.includes('<p>two</p>')));
  ck('a deleted Seed Vault seed is in no file', d.seedVault.length === 0 && !left.some(([, t]) => t.includes('legal winner')));
  ck('a deleted document is gone', d.documents.length === 0 && !left.some(([, t]) => t.includes('My will')));
  await A.settle();
  ck('nothing is left behind in the request folder', readdirSync(join(A.vault, 'seeds')).filter((n) => !n.startsWith('.') && n !== 'master-seed.json').length === 0, readdirSync(join(A.vault, 'seeds')));
  })()]);
  ck('no page errors', errors.length === 0, errors);
} finally {
  await A.stop(); await B.stop(); await browser.close();
  if (process.env.KEEP) console.log('kept: ' + ROOT); else rmSync(ROOT, { recursive: true, force: true });
}
console.log(`\ntest-backup-roundtrip: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
