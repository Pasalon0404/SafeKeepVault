/**
 * test-screen-state.mjs — a screen never shows a result, a choice or a button
 * that belongs to something entered before.
 *
 * The BUILT app in Chromium: COLDCARD restore, Shamir and Seed XOR recovery,
 * Shamir Backup's custom numbers and share checker, pasted seed words,
 * BIP-85, the 2FA scan and the flash drive list; and every field in a tool
 * has a name screen readers can say.
 * Run (after `npm run build`), with CHROMIUM_BINARY:  node test-screen-state.mjs
 */
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra !== undefined && !cond) ? '  → ' + JSON.stringify(extra).slice(0, 500) : ''}`); };
const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }
const W12 = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const errors = [];
async function open(name, run) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const p = await ctx.newPage(); p.setDefaultTimeout(20000);
  p.on('pageerror', (e) => errors.push(name + ': ' + e.message));
  p.on('dialog', (d) => d.accept().catch(() => {}));
  try {
    await p.goto(app.href);
    await p.waitForFunction(() => window.SafeKeepOS && window.BtcMath && window.ShareFlow && window.TwoFA && window.SLIP39 && typeof s39_onCustomChange === 'function');
    await p.evaluate((w) => { window.el = (id) => document.getElementById(id); window.SeedSession.set({ type: 'seed', mnemonic: w, fingerprint: 'b8688df1', wordCount: 12, default: true }); }, W12);
    await run(p);
  } catch (e) { ck(name + ' ran', false, e.message); } finally { await ctx.close(); }
}

await Promise.all([
  open('COLDCARD', async (p) => {
    const r = await p.evaluate(async () => {
      const make = (l) => ({ mnemonic: l, problems: [], words: 12, fingerprint: l + 'MAIN', chain: 'BTC', notesForUser: [], seedVaultItems: [{ kind: 'words', mnemonic: l + '2', words: 12, fingerprint: l + 'SV0', label: l }],
        multisig: [], multisigErrors: [], noteItems: [{ title: l + ' note', kind: 'note' }], notesSkipped: 0 });
      _ccbSummary = make('A'); _ccbRenderReview();
      document.querySelector('input[name="ccb-seed-pick"][value="0"]').checked = true;
      document.querySelector('.ccb-note-pick').checked = false;
      _ccbLoadBytes(new Uint8Array([1, 2, 3]), 'b.7z');
      const emptied = el('ccb-review').innerHTML;
      _ccbSummary = make('B'); _ccbRenderReview();
      return [emptied, document.querySelector('.ccb-note-pick').checked, el('ccb-restore-btn').textContent];
    });
    ck('a second COLDCARD backup starts with its own choices', r[0] === '' && r[1] === true && /BMAIN/.test(r[2]), r);
  }),
  open('Shamir recovery', async (p) => {
    const r = await p.evaluate(async () => {
      const shares = (await SLIP39.generateMnemonics(1, [[2, 3]], Buffer.from(crypto.getRandomValues(new Uint8Array(16))), '', 1))[0].map((x) => (Array.isArray(x) ? x.join(' ') : x));
      const view = () => [_s39rShares.length, !!_s39rPending, !!document.getElementById('s39r-restore-btn'), el('s39r-entry-label').textContent];
      const combine = async () => { _s39rShares = shares.slice(0, 2); s39r_renderShareList(); s39r_updateRecoverBtn(); await s39r_recover(); };
      showShamirRecoveryPanel(); const out = [];
      await combine(); out.push(view()); s39r_removeShare(0); out.push(view());
      await combine(); el('s39r-passphrase').value = 'x'; el('s39r-passphrase').dispatchEvent(new Event('input')); out.push(view());
      el('s39r-passphrase').value = '';
      _s39rShares = shares.slice(0, 2); const late = s39r_recover(); s39r_removeShare(0); await late; out.push(view());
      return out;
    });
    ck('Shamir: combining offers a wallet to restore', r[0][1] && r[0][2], r);
    ck('…removing a share takes it away, and the next box is Share 2', !r[1][1] && !r[1][2] && r[1][3] === 'Share 2', r[1]);
    ck('…so does another passphrase', !r[2][1] && !r[2][2], r[2]);
    ck('…and a share removed while combining', !r[3][1] && !r[3][2], r[3]);
  }),
  open('XOR recovery', async (p) => {
    const r = await p.evaluate(async () => {
      const bip = window.BtcMath.bip39, wl = window.BtcMath.wordlist, a = crypto.getRandomValues(new Uint8Array(16)), b = crypto.getRandomValues(new Uint8Array(16));
      const view = () => [!!_xrrRecoveredMnemonic, el('xrr-result').style.display, el('xrr-result-grid').innerHTML === '', el('xrr-action-btns').style.display];
      showXorRecoveryPanel(); xrr_setWordCount(12); xrr_setCount(2); const out = [];
      const fill = async () => { _xrrBoxes[0].setWords(bip.entropyToMnemonic(a, wl).split(' ')); _xrrBoxes[1].setWords(bip.entropyToMnemonic(b, wl).split(' ')); await xrr_combine(); };
      await fill(); out.push(view()); xrr_validateAll(); out.push(view()); xrr_clearShare(0); out.push(view());
      await fill(); out.push(view()); hideXorRecoveryPanel(); out.push([!!_xrrRecoveredMnemonic, 'none', el('xrr-result-grid').innerHTML === '', 'flex']);
      return out;
    });
    const gone = JSON.stringify([false, 'none', true, 'flex']);
    ck('XOR: combining shows the seed, and it stays while nothing changes', r[0][0] && !r[0][2] && JSON.stringify(r[1]) === JSON.stringify(r[0]), r);
    ck('…clearing a share takes the seed away and offers Combine again', JSON.stringify(r[2]) === gone, r[2]);
    ck('…closing the panel forgets it', r[3][0] && JSON.stringify(r[4]) === gone, r);
  }),
  open('Shamir Backup', async (p) => {
    const r = await p.evaluate(async () => {
      showState('state-slip39');
      const set = (m, n) => { el('s39-custom-m').value = m; el('s39-custom-n').value = n; el('s39-custom-n').dispatchEvent(new Event('input')); return [el('s39-generate-btn').disabled, el('s39-custom-error').textContent, el('s39-threshold-summary').style.display, s39_state.threshold + '/' + s39_state.totalShares]; };
      const out = { ok: set('3', '5'), more: set('6', '5'), one: set('1', '3'), blank: set('', '3'), big: set('2', '17'), all: set('16', '16') };
      set('6', '5'); s39_setPreset(2, 3); out.preset = [el('s39-generate-btn').disabled, el('s39-custom-error').textContent, el('s39-threshold-summary').style.display];
      set('12', '16'); s39_openChecker(); out.counts = Array.from(document.querySelectorAll('#s39-flow .sf-count')).map((b) => b.textContent + (b.classList.contains('active') ? '*' : ''));
      return out;
    });
    ck('Shamir numbers: 3 of 5 and 16 of 16 can be made', !r.ok[0] && !r.ok[1] && r.ok[2] !== 'none' && r.ok[3] === '3/5' && !r.all[0] && r.all[3] === '16/16', r);
    ck('…6 of 5, 1 of 3, a blank and 17 can’t: a reason, no summary, Make Shares off', ['more', 'one', 'blank', 'big'].every((k) => r[k][0] && r[k][1] && r[k][2] === 'none'), r);
    ck('…a preset clears that', !r.preset[0] && r.preset[1] === '' && r.preset[2] !== 'none', r.preset);
    ck('the share checker takes up to 16 shares, set to this backup’s number', r.counts.includes('16') && r.counts.includes('12*'), r.counts);
  }),
  open('Pasted words', async (p) => {
    const r = await p.evaluate(async (words) => {
      const list = words.split(' '), numbered = list.map((w, i) => (i + 1) + '. ' + w).join('\n'), paste = (id, text) => { const dt = new DataTransfer(); dt.setData('text', text); el(id).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); };
      const grids = { 'rst-word-': () => rst_setWordCount(24), 'vtmp-word-': () => vtmp_setWordCount(24), 'ptmp-word-': () => ptmp_setWordCount(24), 'desc-in-word-': () => desc_setInputLength(24), 'arm-in-word-': () => arm_setInputLength(24) };
      const read = (g) => { const a = []; for (let i = 0; document.getElementById(g + i); i++) a.push(el(g + i).value); return a.join(' ').trim(); };
      const out = {};
      for (const g in grids) {
        out[g] = [];
        for (const t of [numbered, list.join(', '), numbered.replace(/\n/g, ' '), '(1) ' + words.toUpperCase()]) { grids[g](); paste(g + '0', t); out[g].push(read(g)); }
        grids[g](); paste(g + '3', 'zoo, wrong'); out[g].push(el(g + '3').value + ' ' + el(g + '4').value + ' ' + el(g + '0').value);
      }
      return out;
    }, W12);
    for (const g in r) ck(`${g}*: numbered, comma-separated and capital lists fill 12 boxes; two words go where pasted`, r[g].slice(0, 4).every((x) => x === W12) && r[g][4] === 'zoo wrong ', r[g]);
  }),
  open('BIP-85', async (p) => {
    const r = await p.evaluate(async () => {
      showState('state-bip85'); await new Promise((x) => setTimeout(x, 300));
      const go = async (v) => { el('bip85-child-index').type = 'text'; el('bip85-child-index').value = v; await bip85_generate(); return [el('bip85-output').style.display !== 'none', el('bip85-deriv-path').textContent, el('boot-status').textContent]; };
      const out = { zero: await go('0') };
      el('bip85-child-index').value = '1'; el('bip85-child-index').dispatchEvent(new Event('input')); out.changed = [el('bip85-output').style.display, el('bip85-result-grid').innerHTML, _bip85LastResult.childMnemonic];
      out.max = await go('2147483647'); out.bad = [];
      for (const v of ['', '1.5', '1e3', '-1', '2147483648', 'abc']) { await go('0'); out.bad.push(await go(v)); }
      return out;
    });
    ck('BIP-85: index 0 and 2147483647 make a child seed', r.zero[0] && r.max[0] && /2147483647/.test(r.max[1]), r);
    ck('…changing the index takes the old child seed away', JSON.stringify(r.changed) === '["none","",""]', r.changed);
    ck('…blank, 1.5, 1e3, -1, 2147483648 and text are refused, with nothing left on screen', r.bad.every((x) => !x[0] && /from 0 to 2147483647/.test(x[2])), r.bad);
  }),
  open('2FA', async (p) => {
    const r = await p.evaluate(async () => {
      const T = window.TwoFA, out = {}, text = () => el('tfa-scan-status').textContent;
      await tfa_init(); out.stop = el('tfa-stop-btn').disabled;
      tfa_onScan('otpauth://totp/Site:me?issuer=Site'); out.none = [_tfaAccounts.length, text()];
      tfa_onScan('otpauth://totp/Site:me?secret=JBSWY3DPEHPK3PXP&issuer=Site&period=60'); out.sixty = [_tfaAccounts[0].period, tfa_stripFlags(_tfaAccounts[0]).period, T.buildOtpauthUri(_tfaAccounts[0]), el('tfa-table-body') ? el('tfa-table-body').innerText : document.getElementById('state-2fa').innerText];
      Object.assign(_tfaAccounts[0], { period: 30, committed: true }); _tfaDirty = false; _tfaSeen = {};   // as after opening the tool again
      tfa_onScan('otpauth://totp/Site:me?secret=JBSWY3DPEHPK3PXP&issuer=Site&period=60'); out.again = [_tfaAccounts.length, _tfaAccounts[0].period, _tfaAccounts[0].committed, _tfaDirty];
      out.periods = ['', '0', 'x', '-5', '45'].map((v) => T.otpPeriod(v));
      return out;
    });
    ck('2FA: Stop Scan is off while the camera is off', r.stop === true);
    ck('…a QR code with no secret is refused', r.none[0] === 0 && /no usable secret/.test(r.none[1]), r.none);
    ck('…a 60-second account keeps its 60 seconds', r.sixty[0] === 60 && r.sixty[1] === 60 && /period=60/.test(r.sixty[2]), r.sixty);
    ck('…scanning one saved as 30 corrects it and asks for a save', JSON.stringify(r.again) === '[1,60,false,true]', r.again);
    ck('…a missing or impossible period is 30', r.periods.join() === '30,30,30,30,45', r.periods);
  }),
  open('Output Descriptor', async (p) => {
    const r = await p.evaluate(async (w) => {
      const Z = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong', L = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above', A = 'abandon '.repeat(11) + 'about';
      const type = (id, v) => { el(id).value = v; el(id).dispatchEvent(new Event(el(id).tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); };
      const gone = () => !desc_state.currentDescriptor && el('desc-output').style.display === 'none' && !el('desc-descriptor-text').textContent;
      showState('state-descriptor'); desc_setMode('single'); desc_showSeedGrid(w, 'x'); desc_setScript('84');
      const out = {}, after = async (name, act) => { await desc_generate(); const had = !gone(); act(); out[name] = had && gone(); };
      await after('address type', () => el('desc-st-86').click());
      await after('passphrase', () => type('desc-passphrase', 'x')); type('desc-passphrase', '');
      await after('seed', () => desc_showSeedGrid(Z, 'x')); desc_showSeedGrid(w, 'x');
      await desc_generate(); el('desc-st-86').click(); desc_showSeedGrid(w, 'x'); await desc_generate(); desc_showSeedGrid(w, 'x'); out['same seed again keeps it'] = !gone();
      const late = desc_generate(); el('desc-st-84').click(); await late; out['edited while building'] = gone();
      const key = async (m) => (await _descLocalKeyOrigin(m, '', '84')).origin, k2 = await key(Z), k3 = await key(L), k4 = await key(A);
      desc_setMode('multi'); type('desc-ms-xpub-2', k2); type('desc-ms-xpub-3', k3);
      await after('co-signer key', () => type('desc-ms-xpub-3', k4));
      await after('co-signer fingerprint', () => type('desc-ms-fp-3', '12345678')); type('desc-ms-xpub-3', k4);
      await after('Key 1 passphrase', () => type('desc-ms-passphrase', 'x')); type('desc-ms-passphrase', '');
      await after('threshold', () => type('desc-ms-m', '3')); type('desc-ms-m', '2');
      await after('multisig address type', () => type('desc-ms-addr-type', '49')); type('desc-ms-addr-type', '84');
      await desc_generate(); const multi = desc_state.currentDescriptor;
      // Import
      desc_setMode('verify');
      const shown = () => el('desc-verify-result').style.display === 'block', check = async (d) => { type('desc-verify-input', d); await desc_verify(); };
      await check(multi); const ok = shown() && !!_descVerified && el('desc-verify-path-warning').hidden; type('desc-verify-input', multi + ' ');
      out['import text'] = ok && !shown() && !_descVerified;
      await check(multi); type('desc-verify-passphrase', 'x'); out['import passphrase'] = !shown() && !_descVerified; type('desc-verify-passphrase', '');
      type('desc-verify-input', multi); const slow = desc_verify(); type('desc-verify-input', 'x'); await slow;
      out['import edited while checking'] = !shown() && !_descVerified && !el('desc-verify-btn').disabled && el('desc-verify-btn').textContent === 'Check Descriptor';
      // Keys made for another address type
      const root = BtcMath.HDKey.fromMasterSeed(BtcMath.bip39.mnemonicToSeedSync(w));
      const k = (path) => '[' + root.fingerprint.toString(16).padStart(8, '0') + '/' + path + ']' + root.derive('m/' + path.replace(/h/g, "'")).publicExtendedKey + '/<0;1>/*';
      const sum = (d) => d + '#' + desc_checksum(d), warn = async (d) => { await check(sum(d)); return el('desc-verify-path-warning').hidden ? '' : el('desc-verify-path-warning').textContent; };
      out.wrong = [await warn('wpkh(' + k('49h/0h/0h') + ')'), await warn('tr(' + k("84'/0'/0'") + ')'), await warn('pkh(' + k("48'/0'/0'/2'") + ')'), await warn(multi.replace(/#.*/, '').replace(/2'\]/g, "1']"))];
      out.right = [await warn('wpkh(' + k('84h/0h/0h') + ')'), await warn('sh(wpkh(' + k("49'/0'/0'") + '))'), await warn('tr(' + k("86'/0'/0'") + ')'), await warn('pkh(' + k("44'/0'/0'") + ')'), await warn('wpkh(' + k("0'") + ')'), await warn(multi.replace(/#.*/, ''))];
      return out;
    }, W12);
    const { wrong, right, ...edits } = r;
    for (const [name, ok] of Object.entries(edits)) ck('Output Descriptor, edited: ' + name, ok === true, ok);
    ck('Import warns about a key made for another address type', /Nested SegWit key \(m\/49/.test(wrong[0]) && /Native SegWit key/.test(wrong[1]) && /multisig key/.test(wrong[2]) && /Key 1 is a Nested SegWit multisig key.*Key 3/.test(wrong[3]), wrong);
    ck('…and says nothing about ordinary ones', right.join('') === '', right);
  }),
  open('Message Signer', async (p) => {
    const r = await p.evaluate(async () => {
      const type = (id, v) => { el(id).value = v; el(id).dispatchEvent(new Event(el(id).tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); };
      const ready = async () => { for (let i = 0; i < 100 && !_authDerivedKey; i++) await new Promise((f) => setTimeout(f, 50)); };
      const signed = () => el('auth-result').style.display === 'block' && !!_authLastSignature;
      showState('state-auth'); auth_init(); await ready();
      const out = {}, after = async (name, act) => { await ready(); type('auth-message', 'pay 1'); await auth_sign(); const had = signed(); await act(); out[name] = had && !signed(); };
      await after('message', () => type('auth-message', 'pay 2'));
      await after('address type', () => type('auth-path-preset', '86')); type('auth-path-preset', '84');
      await after('path', () => type('auth-path-custom', "m/84'/0'/0'/0/1"));
      out['the old key can’t sign for a new path'] = !_authDerivedKey; await auth_sign(); out['…so nothing is signed'] = !signed();
      await ready(); type('auth-message', 'a'); const late = auth_sign(); type('auth-message', 'b'); await late; out['edited while signing'] = !signed();
      type('auth-message', 'pay 1'); await auth_sign();
      const a = el('auth-result-address').textContent, s = _authLastSignature, res = el('auth-verify-result');
      for (const [id, name] of [['auth-verify-address', 'verify address'], ['auth-verify-message', 'verify message'], ['auth-verify-sig', 'verify signature']]) {
        type('auth-verify-address', a); type('auth-verify-message', 'pay 1'); type('auth-verify-sig', s); await auth_verify();
        const had = res.style.display === 'block' && /Valid/.test(res.textContent); type(id, 'x'); out[name] = had && res.style.display === 'none' && !res.textContent;
      }
      return out;
    });
    for (const [name, ok] of Object.entries(r)) ck('Message Signer: ' + name, ok === true, ok);
  }),
  open('Flash drive list and names', async (p) => {
    const r = await p.evaluate(() => {
      const box = el('psbt-flash-in'), draw = (o) => { _psbtFlash = Object.assign({ present: true, label: 'USB', files: [{ name: 'a.psbt', size: 900, mtime: 1760000000 }], others: 0 }, o); _psbtRenderFlashIn(); return box.querySelector('button'); };
      const one = draw(), two = draw(), three = draw({ files: [{ name: 'b.psbt', size: 1, mtime: 1 }] });
      const unnamed = Array.from(document.querySelectorAll('.skb-container input, .skb-container select, .skb-container textarea, [id^="state-"] input, [id^="state-"] select, [id^="state-"] textarea'))
        .filter((e) => !['hidden', 'file', 'button', 'submit'].includes(e.type) && e.getAttribute('aria-hidden') !== 'true' && !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.title && !e.placeholder).map((e) => e.id || e.className);
      return { same: one === two, redrawn: three !== one && /b\.psbt/.test(three.textContent), unnamed: [...new Set(unnamed)] };
    });
    ck('the flash drive list is redrawn only when it changed', r.same && r.redrawn, r);
    ck('every field has a name', r.unnamed.length === 0, r.unnamed);
  }),
]);
ck('no page errors', errors.length === 0, errors);
await browser.close();
console.log(`\ntest-screen-state: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
