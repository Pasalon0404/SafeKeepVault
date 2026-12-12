/**
 * test-usb-sheets.mjs — every print place can print on a USB printer, in the BUILT app.
 *
 * Each of the 11 places that prints a sheet has a "Print on a USB Printer"
 * button next to its Print button. It opens the shared printer panel (usbp_*),
 * which shows the sheet, finds the printer and sends the sheet to the helper
 * as a "page" request (pieces of text, black boxes and QR codes, in mm).
 *
 * For each place this fills in the tool the way a user would leave it, opens
 * the panel, prints on the dev build's pretend printer, and then:
 *   - checks what the sheet says (the words, the fingerprint, the passphrase…);
 *   - decodes every QR code on it and compares it with what it must hold;
 *   - hands the whole request to the helper's own checker (field_pages in
 *     usbbootdrive/safekeep-print.py), which is what the printer would get.
 * Plus: a passphrase the printer's font can't print exactly is refused, and
 * the panel is wiped when it closes.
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
const DESC = "wpkh([b8688df1/84'/0'/0']xpub6CatWdiZiodmUeTDp8LT5or8nmbKNcuyvz7WyksVFkKB4RHwCD3XyuvPEbvqAQY3rAPshWcMLoP2fMFMKHPJ4ZeZXYVUhLv1VMrjPC7PW6V/0/*)#abcd1234";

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

console.log('\n1. Seed Management');
{
    const sh = await printIt('Seed Management', async () => {
        showState('state-armory');
        await new Promise((r) => setTimeout(r, 1200));
        try { await arm_deriveWallet(); } catch (_) {}
        await new Promise((r) => setTimeout(r, 1500));
        arm_printUsb();
    });
    if (sh) {
        sheets.arm = sh;
        const t = textOf(sh), q = await qrsOf(sh);
        const xpub = await page.evaluate(() => document.getElementById('arm-xpub').textContent.trim());
        ck('…the last word, never the whole seed', t.includes('12  yellow') && !t.includes('legal winner'), t.slice(0, 300));
        ck('…the xpub in full, and its QR code holds it', t.replace(/\n/g, '').includes(xpub) && q.includes(xpub), JSON.stringify(q));
        const addrs = await page.evaluate(() => [...document.querySelectorAll('#arm-addr-body tr td:nth-child(2)')].map((td) => td.textContent.trim()));
        ck('…first receive addresses, each one in full', addrs.length >= 5 && addrs.every((a) => t.includes(a)), JSON.stringify(addrs));
        ck('…the button sits next to Print PDF', await page.evaluate(() => !!document.getElementById('arm-usb-print-btn')));
    }
}

console.log('\n2. BIP-85 child seed');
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

console.log('\n3. Passphrase');
{
    const pp = 'correct  horse battery staple';   // two spaces: printed exactly
    const sh = await printIt('Passphrase', (p) => {
        document.getElementById('cipher-passphrase').value = p;
        pp_printUsb();
    }, pp);
    if (sh) {
        sheets.pp = sh;
        const t = textOf(sh);
        ck('…the passphrase exactly, both spaces kept', t.includes(pp), t.slice(0, 300));
        ck('…the seed identity', t.includes('B8688DF1') || t.toLowerCase().includes('b8688df1'), t);
    }
    const mirror = await page.evaluate(() => {
        const a = document.getElementById('pp-print-btn'), b = document.getElementById('pp-usb-print-btn');
        a.style.display = 'inline-block';
        return new Promise((r) => setTimeout(() => { const on = b.style.display; a.style.display = 'none'; setTimeout(() => r([on, b.style.display]), 50); }, 50));
    });
    ck('…the USB button shows and hides with Print PDF', mirror[0] === 'inline-block' && mirror[1] === 'none', JSON.stringify(mirror));
    await page.evaluate(() => { window._devLastSheet = null; usbp_close(); document.getElementById('cipher-passphrase').value = 'café au lait'; pp_printUsb(); });
    await page.waitForTimeout(400);
    const refused = await page.evaluate(() => ({ open: !!document.getElementById('usbp-overlay'), status: document.body.innerText.includes('can’t print exactly') || document.body.innerText.includes("can't print exactly") }));
    ck('…a passphrase with "é" is refused (it would print as a different passphrase)', !refused.open && refused.status, JSON.stringify(refused));
    await page.evaluate(() => { document.getElementById('cipher-passphrase').value = ''; });
}

console.log('\n4. Output Descriptor');
{
    const sh = await printIt('Output Descriptor', async (d) => {
        showState('state-descriptor');
        desc_state.mode = 'multi';
        desc_state.imported = { isMulti: true };
        desc_state.currentDescriptor = d;
        document.getElementById('desc-address-list').innerHTML =
            '<div><span>m/0/0</span> &nbsp; bc1qaddress0</div><div><span>m/0/1</span> &nbsp; bc1qaddress1</div>';
        await desc_printUsb();
    }, DESC);
    if (sh) {
        sheets.desc = sh;
        const t = textOf(sh), q = await qrsOf(sh);
        ck('…the descriptor in full, and its QR code holds it', t.replace(/\n/g, '').includes(DESC) && q.includes(DESC), JSON.stringify(q));
        ck('…the receive addresses, with their paths', t.includes('m/0/0') && t.includes('bc1qaddress1'), t);
        ck('…no seed or passphrase box for an imported multisig', !/CHECKSUM|PASSPHRASE APPLIED/.test(t), t);
    }
    await page.evaluate(() => { desc_state.imported = null; desc_state.mode = 'single'; });
}

console.log('\n5. Encrypted backup (BIP-138)');
{
    const b64 = 'QklQMTM4' + 'A'.repeat(600);
    const sh = await printIt('BIP-138', (b) => { _dbk = { name: 'Family 2-of-3', fps: ['b8688df1', '0c0ffee0'], b64: b }; dbk_printUsb(); }, b64);
    if (sh) {
        sheets.dbk = sh;
        const t = textOf(sh), q = await qrsOf(sh);
        ck('…the wallet name, the fingerprints, the text and its QR code', t.includes('Family 2-of-3') && t.includes('b8688df1, 0c0ffee0') && t.replace(/\n/g, '').includes(b64) && q.includes(b64));
        ck('…no "this sheet holds" vault note (it holds no secret)', await page.evaluate(() => document.getElementById('usbp-vault-note')?.hidden !== false));
    }
}

console.log('\n6. Wallet Record');
{
    const sh = await printIt('Wallet Record', (d) => {
        document.getElementById('wrec-title').value = 'Cold savings';
        document.getElementById('wrec-purpose').value = 'Long-term';
        document.getElementById('wrec-descriptor').value = d;
        wrec_printUsb();
    }, DESC);
    if (sh) {
        sheets.wrec = sh;
        const t = textOf(sh), q = await qrsOf(sh);
        ck('…the title, the purpose and the import notes', t.includes('Wallet Record: Cold savings') && t.includes('Long-term') && t.includes('Use the QR code to import'), t.slice(0, 400));
        ck('…the descriptor in full, and its QR code holds it', t.replace(/\n/g, '').includes(DESC) && q.includes(DESC), JSON.stringify(q));
    }
}

console.log('\n7. SeedQR blank grid');
for (const n of [21, 25]) {
    const sh = await printIt(`Blank ${n}x${n} grid`, (g) => { sqr_state.lastGridSize = g; sqr_printBlankGridUsb(); }, n);
    if (sh) {
        sheets['grid' + n] = sh;
        const it = sh.pages[0].items, t = textOf(sh);
        const lines = it.filter((i) => i.k === 'r' && (i.w < 0.5 || i.h < 0.5));
        ck(`…${n + 1} lines each way, numbers on all four sides, the fill-in lines`, lines.length >= 2 * (n + 1) && it.filter((i) => i.k === 't' && i.s === String(n)).length === 4 && t.includes('Fingerprint') && t.includes('Seed phrase final word'), `${lines.length} lines`);
        ck('…one page, no QR code', sh.pages.length === 1 && !it.some((i) => i.k === 'q'));
    }
}

console.log('\n8. 2FA');
{
    const sh = await printIt('2FA', () => {
        _tfaAccounts = [
            { committed: true, issuer: 'Example', account: 'me@example.com', otpType: 'totp', digits: 6, algorithm: 'SHA1', secret: 'JBSWY3DPEHPK3PXP', period: 30 },
            { committed: true, issuer: 'Bank', account: 'alice', otpType: 'totp', digits: 8, algorithm: 'SHA256', secret: 'GEZDGNBVGY3TQOJQ', period: 30 },
            { committed: false, issuer: 'Unsaved', account: 'x', otpType: 'totp', digits: 6, algorithm: 'SHA1', secret: 'AAAA' },
        ];
        tfa_printUsb();
    });
    if (sh) {
        sheets.tfa = sh;
        const t = textOf(sh), q = await qrsOf(sh);
        ck('…each saved account with its secret, never an unsaved one', t.includes('JBSWY3DPEHPK3PXP') && t.includes('GEZDGNBVGY3TQOJQ') && !t.includes('Unsaved'), t);
        const want = await page.evaluate(() => _tfaAccounts.filter((a) => a.committed).map((a) => window.TwoFA.buildOtpauthUri(a)));
        ck('…a QR code per account holding its otpauth link', want.length === 2 && want.every((u) => q.includes(u)), JSON.stringify({ q, want }));
    }
}

console.log('\n9. Seed XOR share');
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
        const has = [...host.querySelectorAll('button')].some((b) => b.textContent === 'Print on a USB Printer');
        f.destroy(); host.remove(); return has;
    }, SEED);
    ck('…the shares screen has a "Print on a USB Printer" button for each share', btn);
}

console.log('\n10. SLIP-39 share');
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

console.log('\n11. Notes');
{
    const body = 'Safe deposit box 214 at the bank on Main Street.\nKey is with Mom.\n' + 'x'.repeat(500) + '\nCafé';
    const sh = await printIt('Note', (b) => {
        showState('state-securenote');
        document.getElementById('codex-title').value = 'Where things are';
        document.getElementById('codex-editor').innerText = b;
        codex_printUsb();
    }, body);
    if (sh) {
        sheets.codex = sh;
        const t = textOf(sh), q = await qrsOf(sh);
        const plain = body;   // what was typed into the note
        ck('…the title and the text', t.includes('Where things are') && t.includes('Key is with Mom.'), t.slice(0, 300));
        ck('…a note that "é" shows as "?", and the QR parts hold the exact text', t.includes('show as "?"') && q.length === Math.ceil(plain.length / 300) && q.join('') === plain, JSON.stringify({ q: q.map((x) => x && x.slice(-20)), want: plain.slice(-20), n: plain.length }));
    }
}

console.log('\n12. The helper accepts every sheet');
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
        const names = ['arm', 'bip85', 'pp', 'desc', 'dbk', 'wrec', 'grid21', 'grid25', 'tfa', 'xor', 's39', 'codex'];
        for (const k of names) ck(`${k}: ${res[k] || 'not printed'}`, typeof res[k] === 'string' && res[k].startsWith('ok'));
    } finally { rmSync(dir, { recursive: true, force: true }); }
}

console.log('\n13. Closing the panel');
{
    await printIt('Seed Management again', () => arm_printUsb());
    const r = await page.evaluate(() => { usbp_close(); return { gone: !document.getElementById('usbp-overlay'), sheet: usbp_state.sheet, build: usbp_state.build }; });
    ck('…removes it and forgets the sheet', r.gone && !r.sheet && !r.build, JSON.stringify(r));
}

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\nUSB SHEETS: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
