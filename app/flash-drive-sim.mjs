/**
 * A simulated SafeKeep flash drive for tests: the BUILT app in Chromium with
 * the real watchers cut out of safekeep-boot.sh, on a temporary vault. Only
 * the paths are changed (the vault, the signals folder, the helpers).
 * Needs `npm run build` first, python3, 7z and CHROMIUM_BINARY.
 */
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync, openSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OS = join(HERE, '..', 'usbbootdrive');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (spawnSync('7z', ['i'], { stdio: 'ignore' }).status !== 0) { console.log('  SKIP all cases (install p7zip-full)'); process.exit(0); }
const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }

export const BOOT = readFileSync(join(OS, 'safekeep-boot.sh'), 'utf8');
const cut = (from, to) => { const a = BOOT.indexOf(from), b = BOOT.indexOf(to, a); if (a < 0 || b < 0) throw new Error('safekeep-boot.sh changed: ' + from); return BOOT.slice(a, b); };
export const ROOT = mkdtempSync(join(tmpdir(), 'sk-roundtrip-'));
export const USB = join(ROOT, 'transfer'); mkdirSync(USB);
const { chromium } = await import('playwright-core');
export const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
export const errors = [];

export class Drive {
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
      body.replaceAll('/usr/local/lib/safekeep/', OS + '/').replace(/\/tmp\/(safekeep-signals)?/g, (_, sig) => sig ? this.signals : this.dir + '/tmp-'));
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
