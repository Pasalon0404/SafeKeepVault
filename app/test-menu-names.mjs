import { readFileSync } from 'node:fs';
import { readApp } from './shared/assemble.mjs';
/**
 * test-menu-names.mjs — Directions name buttons that exist: wherever the app, a printed share or
 * the vault setup dialog tells someone how to restore, the welcome screen has those exact labels,
 * and names that were replaced don't come back.
 * Run: node test-menu-names.mjs
 */
let pass = 0, fail = 0;
const ck = (n, ok, d = '') => { ok ? pass++ : fail++; console.log((ok ? '  ok   ' : '  FAIL ') + n + (ok || !d ? '' : ': ' + d)); };
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const APP = readApp();
const SETUP = read('../usbbootdrive/setup-vault.sh');
const welcome = read('./src/html/welcome.html');

const TOP = 'I already have a backup';
const labels = [...welcome.matchAll(/<button[^>]*class="welcome-option"[\s\S]*?<b>([^<]+)<\/b>/g)].map(m => m[1]);
ck('the welcome screen has the "' + TOP + '" button', welcome.includes('>' + TOP + '</span>'));
ck('its options were found', labels.length >= 5, labels.join(', '));

// Every direction that starts at the button goes on to one of its options.
const plain = (s) => s.replace(/&rarr;/g, '→').replace(/&[lr]dquo;|\\?"/g, '"');
const steps = [...plain(APP).matchAll(/choose "?I already have a backup"?(?:,? →|, then) "?(.{0,40})/g)].map(m => m[1]);
ck('directions to an option were found', steps.length >= 5, String(steps.length));
for (const s of steps) ck('direction leads to a real option: ' + s.slice(0, 26), labels.some(l => s.startsWith(l)));

const setup = plain(SETUP);
for (const name of [TOP, 'Encrypted backup (.7z)']) ck('vault setup names "' + name + '"', setup.includes('"' + name + '"'));
ck('"Encrypted backup (.7z)" is an option', labels.includes('Encrypted backup (.7z)'));
ck('vault setup names the Courier button as it is', setup.includes('"Receive a Backup with the Courier"') && APP.includes('>Receive a Backup with the Courier</button>'));

for (const old of ['choose Restore via Seed XOR', 'Recover Shamir Backup', 'Shamir Recovery tool', 'Unlock .7z Backup', 'Export Signed PSBT', 'Broadcast Raw Tx', 'Desktop, with a file']) {
  ck('old name is gone: ' + old, !APP.includes(old) && !SETUP.includes(old));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
