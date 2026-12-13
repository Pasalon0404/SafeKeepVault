/**
 * test-entropy-preview-built.mjs — the seed words so far, under the Entropy
 * Generator's meter, in the BUILT app.
 *
 * As entropy is added, a share of the seed's words appears under the meter (about
 * one per 4% of a 24-word seed), all of them recalculated with every addition,
 * never the last word. They must be the real seed:
 *   - Verifiable dice: the words of SHA-256(the rolls so far); with every roll
 *     in, the 23 words shown are the first 23 of the seed Generate makes.
 *   - Mixed: the device's random draw is taken once when collecting starts and
 *     Generate uses that same draw, so again the words shown are the seed's.
 * Plus: Drawn Words mode has no preview; nothing shows before anything is
 * added; the preview goes when the seed is made and when the tool resets; the
 * words can't be selected to copy.
 *
 * Needs `npm run build` first and a Chromium-family browser (CHROMIUM_BINARY).
 * Run:  node test-entropy-preview-built.mjs
 */
import { existsSync } from 'node:fs';
import { createHash, randomInt } from 'node:crypto';
import bip39 from 'bip39';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };

const app = new URL('./dist/boot.html', import.meta.url);
if (!existsSync(app)) { console.error('dist/boot.html is missing: run `npm run build` first.'); process.exit(1); }
const executablePath = [process.env.CHROMIUM_BINARY,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/pw-browsers/chromium',
].find((p) => p && existsSync(p));
if (!executablePath) { console.error('No Chromium-family browser found. Set CHROMIUM_BINARY.'); process.exit(1); }

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath, headless: true, args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(app.href);
await page.waitForFunction(() => window.BtcMath && window.EntropyPreview && window.SKEntropyMix && window.DiceFairness && typeof eob_init === 'function', null, { timeout: 60000 });
await page.evaluate(() => {
    window.__fresh = () => { _eobHasWork = false; eob_init('forge'); showState('state-entropy'); };
    window.__key = (k) => eob_handleDiceKey({ key: k, preventDefault() {} });
    window.__preview = () => {
        const box = document.getElementById('eob-preview');
        const cells = [...document.querySelectorAll('#eob-preview-grid .eob-preview-word')];
        return { shown: !box.hidden, cells: cells.length,
                 words: cells.filter((c) => !c.classList.contains('is-hidden')).map((c) => c.querySelector('.w').textContent),
                 last: cells.length ? cells[cells.length - 1].querySelector('.w').textContent : '' };
    };
});
const settle = () => page.waitForTimeout(350);   // the preview redraws at most every 100 ms
const preview = () => page.evaluate(() => __preview());
const resultWords = () => page.evaluate(() => [...document.querySelectorAll('#eob-result-words .bip85-out-word')].map((e) => e.textContent));
const sha = (s) => createHash('sha256').update(s).digest();

console.log('\n1. Verifiable dice');
{
    await page.evaluate(() => { __fresh(); eob_setEntropyMode('verifiable'); eob_setWordCount(24); });
    await settle();
    ck('nothing shows before the first roll', !(await preview()).shown);
    let fair;
    for (let i = 0; i < 20; i++) {
        fair = Array.from({ length: 99 }, () => randomInt(1, 7));
        if (await page.evaluate((r) => DiceFairness.verifiableDiceGate(r).id === 'ok', fair)) break;
    }
    await page.evaluate((r) => r.forEach((d) => __key(String(d))), fair.slice(0, 10));
    await settle();
    let p = await preview();
    const want10 = bip39.entropyToMnemonic(sha(fair.slice(0, 10).join('')).toString('hex')).split(' ');
    ck('10 of 99 rolls (10%): 24 boxes, the first 2 words showing', p.shown && p.cells === 24 && p.words.length === 2, JSON.stringify(p));
    ck('…the words of SHA-256 of those 10 rolls', p.words.join(' ') === want10.slice(0, 2).join(' '), JSON.stringify({ got: p.words, want: want10.slice(0, 2) }));
    await page.evaluate((d) => __key(String(d)), fair[10]);
    await settle();
    const p11 = await preview();
    ck('one more roll changes them', p11.words.join(' ') !== p.words.join(' '), JSON.stringify([p.words, p11.words]));
    await page.evaluate((r) => r.forEach((d) => __key(String(d))), fair.slice(11, 79));
    await settle();
    p = await preview();
    ck('79 of 99 rolls (80%): 19 words showing', p.words.length === 19, String(p.words.length));
    await page.evaluate((r) => r.forEach((d) => __key(String(d))), fair.slice(79));
    await settle();
    p = await preview();
    ck('all 99 rolls: 23 words, the last still hidden', p.words.length === 23 && /^•+$/.test(p.last), JSON.stringify(p));
    const sel = await page.evaluate(() => getComputedStyle(document.getElementById('eob-preview')).userSelect);
    ck('the words can\'t be selected to copy', sel === 'none', sel);
    await page.evaluate(() => eob_forgeSeed());
    await settle();
    const made = await resultWords();
    ck('Generate: the seed\'s first 23 words are the 23 shown', made.length === 24 && made.slice(0, 23).join(' ') === p.words.join(' '), JSON.stringify({ made, shown: p.words }));
    ck('…and it is the seed of SHA-256(the rolls)', made.join(' ') === bip39.entropyToMnemonic(sha(fair.join('')).toString('hex')));
    ck('…and the preview has gone (the result shows the words)', !(await preview()).shown);
}

console.log('\n2. Mixed');
for (const words of [24, 12]) {
    await page.evaluate((w) => { __fresh(); eob_setEntropyMode('mixed'); eob_setWordCount(w); }, words);
    await settle();
    ck(`${words} words: nothing shows before anything is added`, !(await preview()).shown);
    const target = words === 24 ? 256 : 128;
    await page.evaluate((t) => { for (let i = 0; i < 8; i++) eob_addToPool('dice:' + (1 + (i % 6)) + '|', t / 16); }, target);
    await settle();
    let p = await preview();
    ck(`${words} words, 50%: half the words show`, p.shown && p.cells === words && p.words.length === words / 2, JSON.stringify(p));
    const before = p.words.join(' ');
    await page.evaluate(() => eob_addToPool('card:QH|', 5.7));
    await settle();
    p = await preview();
    ck('…one card changes them', p.words.join(' ') !== before);
    await page.evaluate((t) => { for (let i = 0; i < 12; i++) eob_addToPool('cam:' + i.toString(16) + '|', t / 20); }, target);
    await settle();
    p = await preview();
    ck(`…full: ${words - 1} words, the last hidden`, p.words.length === words - 1 && /^•+$/.test(p.last), JSON.stringify(p));
    const drawsBefore = await page.evaluate(() => !!_eobPreviewDevice);
    ck('…the device draw was taken when collecting started, and is kept for Generate', drawsBefore);
    await page.evaluate(() => eob_forgeSeed());
    await settle();
    const made = await resultWords();
    ck(`Generate: the seed's first ${words - 1} words are the ones shown`, made.length === words && made.slice(0, -1).join(' ') === p.words.join(' '), JSON.stringify({ made, shown: p.words }));
    ck('…the device draw is wiped, and the preview has gone', await page.evaluate(() => _eobPreviewDevice === null) && !(await preview()).shown);
}
{
    // Many tiny additions at once (the mouse): one redraw, still right.
    await page.evaluate(() => { __fresh(); eob_setEntropyMode('mixed'); eob_setWordCount(24); });
    const calls = await page.evaluate(async () => {
        let n = 0; const real = _eobRenderPreview;
        _eobRenderPreview = function () { n++; return real.apply(this, arguments); };
        for (let i = 0; i < 300; i++) eob_addToPool('m:' + i + ',' + (i * 7) + '|', 0.3);
        await new Promise((r) => setTimeout(r, 350));
        _eobRenderPreview = real;
        return n;
    });
    ck('300 mouse samples at once: drawn once or twice, not 300 times', calls >= 1 && calls <= 2, String(calls));
    const p = await preview();
    ck('…showing the words for 90 bits (35% of 256): 8', p.words.length === 8, String(p.words.length));
}

console.log('\n3. Other cases');
{
    await page.evaluate(() => { __fresh(); eob_setEntropyMode('mixed'); eob_setWordCount(24); eob_addToPool('dice:3|', 120); });
    await settle();
    const on = (await preview()).shown;
    await page.evaluate(() => eob_setEntropyMode('words'));
    await settle();
    ck('Drawn Words mode: no preview (the words are typed in)', on && !(await preview()).shown);
    await page.evaluate(() => eob_setEntropyMode('mixed'));
    await settle();
    ck('…back to Mixed: it shows again', (await preview()).shown);
    await page.evaluate(() => eob_cancel());
    await settle();
    ck('Cancel: the preview and the device draw are gone', !(await preview()).shown && await page.evaluate(() => _eobPreviewDevice === null && document.getElementById('eob-preview-grid').textContent === ''));
    const css = await page.evaluate(() => [...document.styleSheets].some((s) => { try { return [...s.cssRules].some((r) => r.conditionText && /reduced-motion/.test(r.conditionText) && /eob-preview-word/.test(r.cssText)); } catch (_) { return false; } }));
    ck('with "reduce motion" set, the words change without the flash', css);
}

ck('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
await browser.close();
console.log(`\nENTROPY PREVIEW (BUILT): ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
