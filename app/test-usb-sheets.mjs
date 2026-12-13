/**
 * test-usb-sheets.mjs — sheets that hold seed words can print on a USB printer, in the BUILT app.
 *
 * Only sheets that print seed words get "Print on a USB Printer" (besides the
 * SeedQR tool, which has its own panel): the BIP-85 child seed, Seed XOR
 * shares and SLIP-39 shares. Every other place prints a PDF only.
 *
 * The button opens the shared printer panel (usbp_*), which shows the sheet,
 * finds the printer and sends the sheet to the helper as a "page" request
 * (pieces of text, black boxes and QR codes, in mm). For each sheet this
 * prints on a pretend printer, then:
 *   - checks what the sheet says (the words, the fingerprint, the share number);
 *   - decodes every QR code on it and compares it with what it must hold;
 *   - hands the whole request to the helper's own checker (field_pages in
 *     usbbootdrive/safekeep-print.py), which is what the printer would get.
 * Plus: no other print place has a USB button, and the panel is wiped when it closes.
 *
 * Needs `npm run build` first, python3, and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-usb-sheets.mjs
 */
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };

const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium',
].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }
const HELPER_DIR = fileURLToPath(new URL('../usbbootdrive/', import.meta.url));

const SEED = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('dialog', (d) => d.dismiss());
await page.goto(app.href);
await page.waitForFunction(() => window.BtcMath && window.SeedSession && window.UsbSheet && window.jsQR && typeof usbp_open === 'function', null, { timeout: 60000 });
await page.evaluate(async (seed) => {
    window.SeedSession.set({ mnemonic: seed, fingerprint: 'B8688DF1', wordCount: 12 });
    // A pretend USB printer in place of the Print Watcher (the dev build's own mock runs only on localhost).
    window.SafeKeepOS.printDetect = () => Promise.resolve({ ok: true, status: 'detected', printers: [{ name: 'Test printer', pcl: true }] });
    window.SafeKeepOS.printPage = (sheet) => { window._devLastSheet = JSON.parse(JSON.stringify(sheet));
        return new Promise((r) => setTimeout(() => r({ ok: true, status: 'printed', printer: 'Test printer', pcl: true, pages: sheet.pages.length }), 100)); };
}, SEED);

/** Open a place's USB sheet, print it on the pretend printer, and return what was sent. */
async function printIt(label, setup, arg) {
    await page.evaluate(() => { window._devLastSheet = null; if (typeof usbp_close === 'function') usbp_close(); });
    const done = await Promise.race([page.evaluate(setup, arg).then(() => 'ok', (e) => 'error: ' + e.message),
                                     new Promise((r) => setTimeout(() => r('timed out'), 30000))]);
    if (done !== 'ok') console.log(`  (${label}: setting up ${done})`);
    const opened = await page.waitForSelector('#usbp-overlay', { timeout: 15000 }).then(() => true, () => false);
    if (!opened) { ck(`${label}: the panel opens`, false, await page.evaluate(() => document.getElementById('skb-status')?.textContent || '')); return null; }
    await page.waitForFunction(() => { const b = document.getElementById('usbp-print'); return b && !b.disabled; }, null, { timeout: 15000 }).catch(() => {});
    const r = await page.evaluate(async () => {
        const preview = document.getElementById('usbp-page');
        const drawn = preview && preview.width > 0 && preview.getContext('2d').getImageData(0, 0, preview.width, preview.height).data.some((v, i) => i % 4 !== 3 && v < 128);
        document.getElementById('usbp-print').click();
        for (let i = 0; i < 50 && !window._devLastSheet; i++) await new Promise((r) => setTimeout(r, 100));
        await new Promise((r) => setTimeout(r, 200));
        return { drawn, sheet: window._devLastSheet, msg: document.getElementById('usbp-msg')?.textContent || '' };
    });
    ck(`${label}: the panel shows the sheet and prints it`, r.drawn && !!r.sheet && /switch the printer off/i.test(r.msg), JSON.stringify({ drawn: r.drawn, sent: !!r.sheet, msg: r.msg }));
    return r.sheet;
}

/** All the text on a sheet, one line per piece, in page order. */
const textOf = (sheet) => sheet.pages.map((p) => p.items.filter((i) => i.k === 't').map((i) => i.s).join('\n')).join('\n');
/** Decode each QR code on the sheet from its modules. */
async function qrsOf(sheet) {
    return page.evaluate((sh) => {
        const out = [];
        for (const p of sh.pages) for (const it of p.items) {
            if (it.k !== 'q') continue;
            const n = it.m.length, s = 4, q = 4, W = (n + 2 * q) * s, d = new Uint8ClampedArray(W * W * 4).fill(255);
            for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (it.m[r][c] === '1') {
                for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) { const o = (((r + q) * s + y) * W + (c + q) * s + x) * 4; d[o] = d[o + 1] = d[o + 2] = 0; }
            }
            const res = window.jsQR(d, W, W);
            out.push(res ? (res.binaryData && res.binaryData.length ? new TextDecoder().decode(new Uint8Array(res.binaryData)) : res.data) : null);
        }
        return out;
    }, sheet);
}
const sheets = {};

console.log('\n1. BIP-85 child seed');
{
    const child = 'girl mad pet galaxy egg matter matrix prison refuse sense ordinary nose';
    const sh = await printIt('BIP-85', (c) => {
        _bip85LastResult = { childMnemonic: c, parentFP: 'B8688DF1', checksum: 'yellow', derivPath: "m/83696968'/39'/0'/12'/0'", childFP: '12345678' };
        bip85_printUsb();
    }, child);
    if (sh) {
        sheets.bip85 = sh;
        const t = textOf(sh), q = await qrsOf(sh);
        ck('…every child word, numbered', child.split(' ').every((w, i) => t.includes(`${i + 1}`) && t.includes(w)), t);
        ck('…the child fingerprint and the parent identity', t.includes('12345678') && t.includes('B8688DF1'));
        ck('…its QR code holds the child seed', q.includes(child), JSON.stringify(q));
    }
}

console.log('\n2. Seed XOR share');
{
    const shares = ['abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', SEED];
    const sh = await printIt('XOR share', (s) => { xor_state.generatedShares = s; xor_state.targetBip32FP = 'b8688df1'; xor_printShareUsb(1); }, shares);
    if (sh) {
        sheets.xor = sh;
        const t = textOf(sh), q = await qrsOf(sh);
        ck('…share 2 of 2, the warning, the fingerprint and its words', t.includes('Share 2 of 2') && t.includes('ALL 2 SHARES REQUIRED') && t.includes('B8688DF1') && t.includes('yellow'), t.slice(0, 400));
        ck('…its QR code holds the share', q.includes(SEED), JSON.stringify(q));
    }
    const btn = await page.evaluate((s) => {
        const host = document.createElement('div'); document.body.appendChild(host);
        const f = window.ShareFlow.mount(host, { idPrefix: 'tst', shares: [s.split(' '), s.split(' ')], wordlist: window.ShareFlow.wordlists.bip39, shareName: 'XOR share', fingerprint: 'x', print: () => {}, usbPrint: () => {}, onFinish() {}, onCancel() {} });
        const has = [...host.querySelectorAll('button')].some((b) => b.textContent === '\u{1F5A8} Print on a USB Printer');
        f.destroy(); host.remove(); return has;
    }, SEED);
    ck('…the shares screen has a "Print on a USB Printer" button for each share', btn);
}

console.log('\n3. SLIP-39 share');
{
    const share = 'academic acid acrobat romp chubby client grief judicial pulse domain flip elevator become spirit heat patent hesitate mustang crowd';
    const sh = await printIt('SLIP-39 share', (s) => { s39_state.generatedShares = [s, s, s]; s39_state.threshold = 2; s39_state.totalShares = 3; s39_printShareUsb(0); }, share);
    if (sh) {
        sheets.s39 = sh;
        const t = textOf(sh), q = await qrsOf(sh);
        ck('…share 1 of 3, any 2 of 3, its words', t.includes('Share 1 of 3') && t.includes('ANY 2 OF 3') && t.includes('mustang'), t.slice(0, 400));
        ck('…its QR code holds the share', q.includes(share), JSON.stringify(q));
    }
}

console.log('\n4. Every other print place prints a PDF only');
{
    const html = await (await import('node:fs/promises')).readFile(new URL('./boot.html', import.meta.url), 'utf8');
    const usbCalls = [...html.matchAll(/(\w+)\(\)">[^<]*Print on a USB Printer</g)].map((m) => m[1]).sort();
    ck('only the child seed has a USB button in the page (SeedQR has its own panel)', JSON.stringify(usbCalls) === '["bip85_printUsb"]', JSON.stringify(usbCalls));
    const gone = ['arm_printUsb', 'pp_printUsb', 'desc_printUsb', 'dbk_printUsb', 'wrec_printUsb', 'sqr_printBlankGridUsb', 'tfa_printUsb', 'codex_printUsb'];
    ck('Seed Management, Passphrase, Descriptor, BIP-138, Wallet Record, blank grid, 2FA and Notes: no USB printing', gone.every((f) => !html.includes(f)), gone.filter((f) => html.includes(f)).join(', '));
    ck('…and their Print buttons are still there', ['onclick="arm_print()"', 'onclick="pp_print()"', 'onclick="desc_printPDF()"', 'onclick="dbk_print()"', 'onclick="wrec_print()"', 'onclick="sqr_printBlankGrid()"', 'onclick="tfa_print()"', 'onclick="codex_print()"'].every((t) => html.includes(t)));
}

console.log('\n5. The helper accepts every sheet');
{
    const dir = mkdtempSync(join(tmpdir(), 'usb-sheets-'));
    try {
        const file = join(dir, 'sheets.json');
        writeFileSync(file, JSON.stringify(sheets));
        const py = `
import json, sys
sys.path.insert(0, sys.argv[1])
import importlib.util
spec = importlib.util.spec_from_file_location('skp', sys.argv[1] + 'safekeep-print.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
out = {}
for k, v in json.load(open(sys.argv[2])).items():
    try:
        pages = m.field_pages({'action': 'page', 'request_id': 'x', 'pages': v['pages']})
        pcl = m.build_sheet(pages)
        out[k] = 'ok %d page(s), %d bytes' % (len(pages), len(pcl))
    except Exception as e:
        out[k] = 'REFUSED: %s' % e
print(json.dumps(out))
`;
        const res = JSON.parse(execFileSync('python3', ['-I', '-c', py, HELPER_DIR, file], { encoding: 'utf8' }));
        const names = ['bip85', 'xor', 's39'];
        for (const k of names) ck(`${k}: ${res[k] || 'not printed'}`, typeof res[k] === 'string' && res[k].startsWith('ok'));
    } finally { rmSync(dir, { recursive: true, force: true }); }
}

console.log('\n6. Closing the panel');
{
    await printIt('Child seed again', () => bip85_printUsb());
    const r = await page.evaluate(() => { usbp_close(); return { gone: !document.getElementById('usbp-overlay'), sheet: usbp_state.sheet, build: usbp_state.build }; });
    ck('…removes it and forgets the sheet', r.gone && !r.sheet && !r.build, JSON.stringify(r));
}

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\nUSB SHEETS: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
