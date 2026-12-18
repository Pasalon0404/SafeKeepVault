/**
 * test-device-settings-save.mjs — Device Options and "Not now" survive a
 * restart, in the BUILT app (dist/boot.html)
 *
 * The chain on the flash drive: the app saves DEVICE_SETTINGS.json (a
 * download into the vault's seeds/), safekeep-boot.sh's Settings Watcher
 * checks it and writes settings/device-settings.json, and the loader at the
 * top of boot.html reads that back at the next start.
 *
 * The bug this covers: the app refuses to save into the vault until it has
 * confirmed the vault is mounted (the sentinel check), and only some saves
 * (a note, a passphrase, the receive index…) ran that check. In a session
 * where you only changed the volume or pressed "Not now", the save was
 * refused every time, so the change was gone after a restart.
 *
 * Here, in a FRESH session that saves nothing else first:
 *   - changing a Device Option downloads DEVICE_SETTINGS.json;
 *   - "Not now" on the backup reminder downloads it with the pause;
 *   - the real Settings Watcher code (taken from safekeep-boot.sh) stores it;
 *   - a new session (empty browser storage, as after a restart) loads both.
 */
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function ck(name, ok, detail) {
  if (ok) { pass++; console.log('  [PASS] ' + name); }
  else { fail++; console.log('  [FAIL] ' + name + (detail ? '\n         ' + detail : '')); }
}

// ---- 1. Source checks ----
console.log('\n1. The vault check runs at startup');
const bootJs = readFileSync(join(HERE, 'shared', 'boot.js'), 'utf8');
ck('boot.js confirms the vault at startup (not only inside some saves)',
  /\n  if \(isBootDrive\(\) && !_ccTemporarySession\(\)\) _isVaultMounted\(\);\n/.test(bootJs));
ck('a save refused before the check starts one, so the next try gets through',
  /BLOCKED download of[\s\S]{0,700}if \(!_ccTemporarySession\(\)\) _isVaultMounted\(\);\s*return false;/.test(bootJs));

// The Settings Watcher's Python, exactly as safekeep-boot.sh runs it.
const bootSh = readFileSync(join(HERE, '..', 'usbbootdrive', 'safekeep-boot.sh'), 'utf8');
const wm = /<<'DSPYEOF'\n([\s\S]*?)\nDSPYEOF\n/.exec(bootSh);
ck('found the Settings Watcher code in safekeep-boot.sh', !!wm);
if (!wm) process.exit(1);
const WATCHER = wm[1];

// ---- 2. The built app ----
const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }

const VAULT = mkdtempSync(join(tmpdir(), 'skds-vault-'));
const SEEDS = join(VAULT, 'seeds'), SETTINGS = join(VAULT, 'settings');
mkdirSync(SEEDS); mkdirSync(SETTINGS);
writeFileSync(join(SEEDS, '.vault-sentinel.json'), JSON.stringify({ uuid: 'test-vault', ts: Date.now() }));

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });

// A session: a new browser context has empty storage, like the RAM profile
// after a restart. Reads of the vault (fetch and the loader's XHR) go to
// the temporary vault; downloads are saved into its seeds/.
async function session() {
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(({ from, to }) => {
    const map = (u) => (typeof u === 'string' && u.startsWith(from) ? to + u.slice(from.length) : u);
    const f = window.fetch;
    window.fetch = function (u, o) { return f.call(this, map(u), o); };
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u, ...rest) { return open.call(this, m, map(u), ...rest); };
  }, { from: 'file:///media/.safekeep-vault/', to: 'file://' + VAULT + '/' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('download', async (d) => { try { await d.saveAs(join(SEEDS, d.suggestedFilename())); } catch (e) { errors.push('download: ' + e.message); } });
  await page.goto(app.href);
  await page.waitForFunction(() => window.SafeKeepOS && typeof dashv2_pauseBackupReminder === 'function', null, { timeout: 30000 });
  return { ctx, page, errors };
}
const dsFiles = () => readdirSync(SEEDS).filter((n) => /^DEVICE_SETTINGS.*\.json$/.test(n));
async function waitForDs(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (dsFiles().length) return true; await sleep(250); }
  return false;
}
// The Settings Watcher: newest request file → settings/device-settings.json.
function runWatcher() {
  const files = dsFiles().map((n) => join(SEEDS, n));
  if (!files.length) return { status: -1, stderr: 'no request file' };
  const r = spawnSync('python3', ['-I', '-', files[files.length - 1], join(SETTINGS, 'device-settings.json'), join(VAULT, 'auto-off.tmp')],
    { input: WATCHER, encoding: 'utf8' });
  for (const f of files) rmSync(f, { force: true });
  return r;
}

console.log('\n2. A fresh session that saves nothing else first');
const AUDIO = JSON.stringify({ enabled: true, volume: 0.35 });
{
  const { ctx, page, errors } = await session();
  ck('the page loaded without errors', errors.length === 0, errors.join(' | '));
  // Device Options writes the setting to localStorage; the sync saves it.
  await page.evaluate((v) => localStorage.setItem('safekeepUiAudio', v), AUDIO);
  ck('changing the volume downloads DEVICE_SETTINGS.json (within 10 s)', await waitForDs(10000));
  const saved = dsFiles().length ? JSON.parse(readFileSync(join(SEEDS, dsFiles()[0]), 'utf8')) : null;
  ck('...holding the new volume', saved && saved.settings && saved.settings.safekeepUiAudio === AUDIO, JSON.stringify(saved));
  const r = runWatcher();
  ck('the Settings Watcher stores it in the vault', r.status === 0 && existsSync(join(SETTINGS, 'device-settings.json')), r.stderr);
  await ctx.close();
}

console.log('\n3. "Not now" in a fresh session');
const SIG = '2026-12-01T10:00:00.000Z|{"codex":{"added":2,"edited":0,"removed":0}}';
{
  const { ctx, page } = await session();
  await sleep(500);
  ck('the volume from the last session came back', await page.evaluate(() => localStorage.getItem('safekeepUiAudio')) === AUDIO);
  await page.evaluate((sig) => { window._dashv2BackupSig = sig; dashv2_pauseBackupReminder(); }, SIG);
  ck('"Not now" downloads DEVICE_SETTINGS.json (within 10 s)', await waitForDs(10000));
  const saved = dsFiles().length ? JSON.parse(readFileSync(join(SEEDS, dsFiles()[dsFiles().length - 1]), 'utf8')) : null;
  const pause = saved && saved.settings && saved.settings.safekeepBackupPause ? JSON.parse(saved.settings.safekeepBackupPause) : null;
  ck('...holding the pause for these changes', pause && pause.sig === SIG, JSON.stringify(saved));
  const r = runWatcher();
  ck('the Settings Watcher stores it', r.status === 0, r.stderr);
  await ctx.close();
}

console.log('\n4. After a restart');
{
  const { ctx, page } = await session();
  await sleep(500);
  const got = await page.evaluate(() => ({ audio: localStorage.getItem('safekeepUiAudio'), pause: localStorage.getItem('safekeepBackupPause') }));
  ck('the volume is still there', got.audio === AUDIO, JSON.stringify(got));
  const p = got.pause ? JSON.parse(got.pause) : null;
  ck('the pause is still there, for the same changes', p && p.sig === SIG, JSON.stringify(got));
  ck('...so the reminder stays paused', await page.evaluate((sig) => _dashv2PauseActive(sig), SIG));
  await ctx.close();
}

await browser.close();
rmSync(VAULT, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
