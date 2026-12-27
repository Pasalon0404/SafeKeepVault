/**
 * test-backup-wait.mjs — how the app waits for a backup, export or restore (shared/boot.js).
 *  - an earlier request's result is never taken for this one's;
 *  - the 60 s limit is for the watcher to start: once it answers "working" a slow backup,
 *    unlock or restore is waited for, not reported as failed;
 *  - with no sign of the watcher it still gives up;
 *  - one backup or export at a time.
 * The clock is simulated. Run: node test-backup-wait.mjs
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0;
const ck = (n, c, x) => { c ? pass++ : fail++; if (!c || process.env.V) console.log((c ? '  PASS ' : '  FAIL ') + n + (c ? '' : '  -> ' + JSON.stringify(x))); };
const SRC = readFileSync(new URL('./shared/boot.js', import.meta.url), 'utf8');
const cut = (a, b) => { const i = SRC.indexOf(a), j = SRC.indexOf(b, i); if (i < 0 || j < 0) throw new Error('not found: ' + a); return SRC.slice(i, j); };
const code = cut('  let _reliquaryBusy = false;', '  /**\n   * Check a backup:') + cut('  async function commitReliquary(', '  /**\n   * Export a small') + cut('  async function exportToTransfer(', '  // =============================================\n  //  POWER SEQUENCE');

/** plan(id, ms since the request): what the result file holds then; null = no file. */
function env(plan) {
  let now = 1e12;
  const sent = [];
  const ctx = vm.createContext({
    console, JSON, Math, Date: Object.assign(function () { return new Date(now); }, { now: () => now, prototype: Date.prototype }),
    btoa, unescape, encodeURIComponent, Promise, Error, TRANSFER_ROOT: '/t', VAULT_ROOT: '/v', RELIQUARY_TMP: '/r', MASTER_SEED_DIR: '/s',
    RELIQUARY_DIRS: { codex: '/v/codex' }, isBootDrive: () => true, setTimeout: () => 0,
    _sleep: async (ms) => { now += ms; await null; },
    _silentDownload: (name, text) => sent.push({ name, at: now, ...JSON.parse(text) }),
    fetch: async (url) => {
      const req = sent.findLast((s) => !/ACK/.test(s.name));
      const r = plan(req.id, now - req.at, url);
      if (!r) throw new Error('no file');
      return { ok: true, json: async () => r };
    },
  });
  vm.runInContext(code + '\nthis.api = { createReliquary, inspectReliquary, commitReliquary, exportToTransfer };', ctx);
  return { ...ctx.api, sent, clock: () => now };
}
const OPS = [
  ['backup', (e) => e.createReliquary(['codex'], 'pw'), 'created'],
  ['unlock', (e) => e.inspectReliquary('b.7z', 'pw'), 'unlocked'],
  ['restore', (e) => e.commitReliquary('overwrite', 'b.7z', 'pw'), 'committed'],
  ['export', (e) => e.exportToTransfer('a.json', '{}'), 'exported'],
];
const MIN = 60000;
for (const [name, run, done] of OPS) {
  let e = env((id, t) => t < 3000 ? { id: 'old', ok: false, error: 'the last one' } : { id, ok: true });
  let r = await run(e);
  ck(`${name}: an earlier failure isn't this one's`, r[done] === true, r);
  e = env((id, t) => ({ id: 'old', ok: true }));
  r = await run(e);
  ck(`${name}: an earlier success isn't either`, r[done] === false && /timed out/.test(r.error), r);
  e = env((id, t) => t < 5000 ? null : t < 20 * MIN ? { id, working: true } : { id, ok: true });
  r = await run(e);
  ck(`${name}: 20 minutes of work is waited for`, r[done] === true, r);
  e = env(() => null);
  const t0 = e.clock();
  r = await run(e);
  ck(`${name}: no watcher: gives up in about a minute at most`, r[done] === false && /timed out/.test(r.error) && e.clock() - t0 < 65000, [r, e.clock() - t0]);
  e = env((id) => ({ id, ok: false, error: 'Archive not found: b.7z' }));
  r = await run(e);
  ck(`${name}: its own error is shown`, r[done] === false && /Archive not found/.test(r.error), r);
}
{
  const e = env((id, t) => t < 5 * MIN ? { id, working: true } : { id, ok: true });
  const first = e.createReliquary(['codex'], 'pw');
  const second = await e.exportToTransfer('a.json', '{}'), third = await e.createReliquary(['codex'], 'pw');
  ck('while a backup runs, an export or second backup is refused with the reason', /still working/.test(second.error) && /still working/.test(third.error) && e.sent.length === 1, [second, third]);
  ck('the backup itself finishes', (await first).created === true);
  ck('and then the next may start', (await e.exportToTransfer('a.json', '{}')).exported === true);
}
console.log(`\ntest-backup-wait: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
