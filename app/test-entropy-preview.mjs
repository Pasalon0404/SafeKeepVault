/**
 * test-entropy-preview.mjs — the seed words shown while the Entropy Generator collects.
 *
 * shared/entropy-preview.js must show the REAL seed so far (the words you get
 * if you stop now), a share of the words at a time, and never the last word.
 * Checked against node:crypto and the separate bip39 package, not the app's
 * own code:
 *   1. How many words show at each point of the meter (never the last one).
 *   2. Verifiable dice: the words are those of SHA-256(rolls), the SeedSigner /
 *      COLDCARD method, and at the full roll count they match the finished
 *      seed (diceRollsToEntropy).
 *   3. Mixed: the words are those of SHA-256(label || device || SHA-256(pool)),
 *      matching mixWithDeviceRandom with the same device draw.
 *   4. Every new roll or pool entry changes the words.
 *   5. Nothing added yet, or a bad roll: no words.
 *
 * Run:  node test-entropy-preview.mjs
 */
import { wordsToShow, previewEntropy, previewWords } from './shared/entropy-preview.js';
import { diceRollsToEntropy, verifiableRollsNeeded } from './shared/entropy-sources.js';
import { mixWithDeviceRandom, MIX_LABEL } from './shared/entropy-harden.js';
import { createHash, randomBytes } from 'node:crypto';
import bip39 from 'bip39';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };
const toMnemonic = (e) => bip39.entropyToMnemonic(Buffer.from(e).toString('hex'));
const sha = (b) => createHash('sha256').update(b).digest();

console.log('\n1. How many words show');
ck('nothing at 0%', wordsToShow(0, 24) === 0 && wordsToShow(-5, 24) === 0 && wordsToShow(NaN, 24) === 0);
ck('24 words: 2 at 10%, 12 at 50%, 19 at 80%', wordsToShow(10, 24) === 2 && wordsToShow(50, 24) === 12 && wordsToShow(80, 24) === 19);
ck('12 words: 1 at 10%, 6 at 50%, 9 at 80%', wordsToShow(10, 12) === 1 && wordsToShow(50, 12) === 6 && wordsToShow(80, 12) === 9);
ck('never the last word, even at 100% or beyond', wordsToShow(100, 24) === 23 && wordsToShow(150, 24) === 23 && wordsToShow(100, 12) === 11);
let rising = true;
for (let p = 0, last = 0; p <= 100; p++) { const n = wordsToShow(p, 24); if (n < last) rising = false; last = n; }
ck('only ever more words as the meter fills', rising);

console.log('\n2. Verifiable dice');
{
    const rolls = '3615242516351'.split('');
    const e = await previewEntropy({ mode: 'verifiable', rolls, words: 24 });
    ck('the entropy is SHA-256 of the rolls so far', Buffer.from(e).equals(sha('3615242516351')));
    const e12 = await previewEntropy({ mode: 'verifiable', rolls: rolls.join(''), words: 12 });
    ck('…its first 16 bytes for 12 words (rolls as a string work too)', Buffer.from(e12).equals(sha('3615242516351').subarray(0, 16)));
    const p = await previewWords({ mode: 'verifiable', rolls, words: 24 }, 50, toMnemonic);
    const want = toMnemonic(sha('3615242516351')).split(' ');
    ck('at 50%: the first 12 words of that seed, the rest hidden', p.shown === 12 && p.words.slice(0, 12).join(' ') === want.slice(0, 12).join(' ') && p.words.slice(12).every((w) => w === null));
    for (const words of [12, 24]) {
        const n = verifiableRollsNeeded(words);
        const all = Array.from({ length: n }, () => String(1 + (randomBytes(1)[0] % 6)));
        const fin = toMnemonic(await diceRollsToEntropy(all, words)).split(' ');
        const full = await previewWords({ mode: 'verifiable', rolls: all, words }, 100, toMnemonic);
        ck(`${words} words, all ${n} rolls: every word but the last matches the finished seed, the last is hidden`,
            full.shown === words - 1 && full.words.slice(0, -1).join(' ') === fin.slice(0, -1).join(' ') && full.words[words - 1] === null);
    }
}

console.log('\n3. Mixed');
{
    const device = new Uint8Array(randomBytes(32));
    const pool = 'dice:3615|card:QH|mouse:183,22,0.7|cam:9f3a';
    const e = await previewEntropy({ mode: 'mixed', pool, device, words: 24 });
    const want = sha(Buffer.concat([Buffer.from(MIX_LABEL), Buffer.from(device), sha(pool)]));
    ck('SHA-256(label || device draw || SHA-256(pool))', Buffer.from(e).equals(want));
    const fin = await mixWithDeviceRandom(new Uint8Array(sha(pool)), 32, { deviceBytes: device });
    ck('…the same entropy the finished seed gets from the same draw', Buffer.from(e).equals(Buffer.from(fin)));
    ck('the device draw is left as it was (the seed still needs it)', device.some((b) => b !== 0));
    const e12 = await previewEntropy({ mode: 'mixed', pool, device, words: 12 });
    ck('12 words: the first 16 bytes', Buffer.from(e12).equals(want.subarray(0, 16)));
    const other = await previewEntropy({ mode: 'mixed', pool, device: new Uint8Array(randomBytes(32)), words: 24 });
    ck('another device draw gives other words', !Buffer.from(other).equals(Buffer.from(e)));
    let threw = false;
    try { await previewEntropy({ mode: 'mixed', pool, device: new Uint8Array(16), words: 24 }); } catch (_) { threw = true; }
    ck('a device draw that isn\'t 32 bytes is refused', threw);
}

console.log('\n4. Every addition changes the words');
{
    const device = new Uint8Array(randomBytes(32));
    let pool = '', rolls = '', prevM = null, prevV = null, allChangedM = true, allChangedV = true;
    for (let i = 0; i < 40; i++) {
        pool += 'dice:' + (1 + (i % 6)) + '|';
        rolls += String(1 + ((i * 5) % 6));
        const m = (await previewWords({ mode: 'mixed', pool, device, words: 24 }, 60, toMnemonic)).words.slice(0, 14).join(' ');
        const v = (await previewWords({ mode: 'verifiable', rolls, words: 24 }, 60, toMnemonic)).words.slice(0, 14).join(' ');
        if (prevM !== null && m === prevM) allChangedM = false;
        if (prevV !== null && v === prevV) allChangedV = false;
        prevM = m; prevV = v;
    }
    ck('Mixed: 40 additions, the words changed every time', allChangedM);
    ck('Verifiable: 40 rolls, the words changed every time', allChangedV);
}

console.log('\n5. Nothing to show');
{
    const device = new Uint8Array(32).fill(7);
    const none = [
        await previewWords({ mode: 'mixed', pool: '', device, words: 24 }, 50, toMnemonic),
        await previewWords({ mode: 'verifiable', rolls: [], words: 24 }, 50, toMnemonic),
        await previewWords({ mode: 'verifiable', rolls: '1237', words: 24 }, 50, toMnemonic),
        await previewWords({ mode: 'words', words: 24 }, 50, toMnemonic),
        await previewWords({ mode: 'verifiable', rolls: '3615', words: 24 }, 0, toMnemonic),
    ];
    ck('empty pool, no rolls, a 7, Drawn Words mode, 0%: no words', none.every((r) => r.shown === 0 && r.words.length === 24 && r.words.every((w) => w === null)), JSON.stringify(none.map((r) => r.shown)));
}

console.log(`\nENTROPY PREVIEW: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
