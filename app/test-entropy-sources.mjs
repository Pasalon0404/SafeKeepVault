/**
 * test-entropy-sources.mjs — entropy credits, Verifiable dice, camera noise bits
 *
 *   1. Verifiable dice matches SeedSigner's published vectors (12 and 24
 *      words) and COLDCARD's documented "123456" example, cross-checked with
 *      node:crypto and the separate bip39 package.
 *   2. Verifiable dice refuses anything but exactly 50 / 99 rolls of 1–6.
 *   3. Camera noise bits: lowest bit of R, G, B only, packed LSB-first.
 *   4. Camera credit: 0 without a previous frame, for a repeated or nearly
 *      repeated frame, or for an all-0 / all-1 frame; 4 bits otherwise.
 *   5. Credits: mouse 0.25 (at most half the target), dice log2(6),
 *      camera 4; no digital-dice source.
 *   6. Playing cards: key parsing, labels, log2(cards left) per card, a full
 *      deck worth log2(52!).
 *   7. boot.html wiring: no hard-coded credits left, the verifiable path skips
 *      the CSPRNG mix and is gated by the pattern check, Mixed hashes the pool
 *      with the device draw, the pool empties after a seed, the camera uses
 *      the noise bits, resets go back to Mixed. test-entropy-built.mjs runs
 *      the same paths in the built app.
 *   8. Draw Your Own Words: the drawn words come back as the first 11 / 23
 *      words, the coin flips are the top bits of the last word (Heads = 1),
 *      the checksum fills the rest, as SeedSigner's "Calc 12th/24th word"
 *      does; all-tails flips equal SeedSigner's "Finalize with zeros"; bad
 *      input is refused; patterned draws are refused; boot.html wiring.
 *
 * Run:  node test-entropy-sources.mjs
 */

import {
    ENTROPY_CREDIT, MOUSE_SHARE_MAX, mouseCredit, VERIFIABLE_DICE_ROLLS, verifiableRollsNeeded,
    diceRollsToEntropy, cameraFrameLsbs, cameraFrameCredit,
    DECK_SIZE, CARD_RANKS, CARD_SUITS, cardRankFromKey, cardSuitFromKey, cardLabel, cardCredit,
    FINAL_WORD_FLIPS, finalWordFlipsNeeded, finalWordEntropy, drawnWordsGate,
} from './shared/entropy-sources.js';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import bip39 from 'bip39';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${(extra && !cond) ? '  → ' + extra : ''}`); };
const throwsAsync = async (fn) => { try { await fn(); return false; } catch { return true; } };
const words = (entropy) => bip39.entropyToMnemonic(Buffer.from(entropy).toString('hex'));

console.log('\n1. Verifiable dice vectors');
// From SeedSigner tests/test_mnemonic_generation.py.
const VECTORS = [
    [24, '522222222222222222222222222222222222222222222555555555555555555555555555555555555555555555555555555',
        'resource timber firm banner horror pupil frozen main pear direct pioneer broken grid core insane begin sister pony end debate task silk empty curious'],
    [24, '222222222222222222222222222222222222222222222555555555555555555555555555555555555555555555555555555',
        'garden uphold level clog sword globe armor issue two cute scorpion improve verb artwork blind tail raw butter combine move produce foil feature wave'],
    [24, '222222222222222222222222222222222222222222222555555555555555555555555555555555555555555555555555556',
        'lizard broken love tired depend eyebrow excess lonely advance father various cram ignore panic feed plunge miss regret boring unique galaxy fan detail fly'],
    [12, '12345612345612345612345612345612345612345612345612',
        'unveil nice picture region tragic fault cream strike tourist control recipe tourist'],
];
for (const [w, rolls, expected] of VECTORS) {
    const e = await diceRollsToEntropy(rolls, w);
    ck(`${w} words from ${rolls.slice(0, 12)}…`, words(e) === expected, words(e));
    const ref = createHash('sha256').update(rolls, 'ascii').digest().subarray(0, w === 12 ? 16 : 32);
    ck(`  matches node:crypto SHA-256`, Buffer.from(e).equals(ref));
}
ck('array input gives the same entropy',
    Buffer.from(await diceRollsToEntropy(VECTORS[3][1].split('').map(Number), 12)).equals(Buffer.from(await diceRollsToEntropy(VECTORS[3][1], 12))));
// COLDCARD's documented example (coldcard.com/docs/verifying-dice-roll-math):
// same method, six rolls, 24 words.
ck('COLDCARD "123456" example uses the same method',
    words(createHash('sha256').update('123456').digest()) ===
    'mirror reject rookie talk pudding throw happy era myth already payment own sentence push head sting video explain letter bomb casual hotel rather garment');

// Ian Coleman's BIP39 tool (src/js/index.js, entropy.js): with a word count
// chosen it takes SHA-256 of the cleaned entropy string. Entropy type
// "Base 10" keeps the digits as typed, so it equals our rolls; type "Dice"
// first turns every 6 into 0, so it differs whenever a 6 was rolled.
{
    const rolls = '35162461352164523613452616345216345261346521634526';
    const e = await diceRollsToEntropy(rolls, 12);
    const sha = (str) => createHash('sha256').update(str).digest();
    ck('Coleman "Base 10" (SHA-256 of the digits as typed) gives the same entropy',
        Buffer.from(e).equals(sha(rolls).subarray(0, 16)));
    ck('Coleman "Dice" (6 counted as 0) gives different entropy',
        !Buffer.from(e).equals(sha(rolls.replace(/6/g, '0')).subarray(0, 16)));
    const ui = readFileSync(new URL('./boot.html', import.meta.url), 'utf8');
    ck('Verifiable Dice explains the Coleman check: Base 10, not Dice, not raw entropy',
        /Ian Coleman&rsquo;s BIP39 tool:<\/strong>[\s\S]{0,200}<em>Show entropy details<\/em>[\s\S]{0,120}entropy type <strong>Base 10<\/strong> \(not Dice/.test(ui) && ui.includes('Its default, &ldquo;Use Raw Entropy&rdquo;'));
    ck('the Mnemonic Length step is highlighted and shows the live word count',
        /<li class="eob-verify-key-step"><strong>Set Mnemonic Length to <span id="eob-verify-words">12<\/span> words<\/strong>, the word count you chose here \(12 or 24\)\./.test(ui)
        && /getElementById\('eob-verify-words'\)[\s\S]{0,120}needed === 99 \? '24' : '12'/.test(ui));
    ck('the dice and card inputs come first, outlined, and the rolls box hides until it has rolls',
        /id="eob-dice-input" class="eob-entry"[\s\S]{0,800}id="eob-dice-display"/.test(ui)
        && /id="eob-cards-input" class="eob-entry"[\s\S]{0,800}id="eob-cards-display"/.test(ui)
        && ui.includes('.eob-dice-display:empty { display: none; }')
        && ui.includes('input.eob-entry { max-width: none; }'));
    ck('Verifiable Dice widens the dice card and puts the cursor in it',
        ui.includes("diceCard.classList.toggle('eob-card-wide', _eobVerifiable)")
        && /if \(_eobVerifiable\) \{\s*var diceInput = document\.getElementById\('eob-dice-input'\);[\s\S]{0,120}diceInput\.focus/.test(ui));
    ck('...with the warning to check websites only with practice rolls',
        ui.includes('Check a website only with practice rolls.') && ui.includes('use its offline copy on a computer that never goes online again'));
}

console.log('\n2. Verifiable dice input rules');
ck('12 words need 50 rolls, 24 need 99', verifiableRollsNeeded(12) === 50 && verifiableRollsNeeded(24) === 99 && VERIFIABLE_DICE_ROLLS[12] === 50);
ck('other word counts are refused', (() => { try { verifiableRollsNeeded(18); return false; } catch { return true; } })());
ck('49 rolls refused for 12 words', await throwsAsync(() => diceRollsToEntropy('1'.repeat(49), 12)));
ck('51 rolls refused for 12 words', await throwsAsync(() => diceRollsToEntropy('1'.repeat(51), 12)));
ck('100 rolls refused for 24 words', await throwsAsync(() => diceRollsToEntropy('1'.repeat(100), 24)));
ck('a 0 is refused', await throwsAsync(() => diceRollsToEntropy('0' + '1'.repeat(49), 12)));
ck('a 7 is refused', await throwsAsync(() => diceRollsToEntropy('7' + '1'.repeat(49), 12)));
ck('lengths are 16 and 32 bytes',
    (await diceRollsToEntropy('3'.repeat(50), 12)).length === 16 && (await diceRollsToEntropy('3'.repeat(99), 24)).length === 32);

console.log('\n3. Camera noise bits');
{
    // Two pixels: (R,G,B,A) = (1,0,3,255) and (2,5,0,255) → bits 1,0,1, 0,1,0
    const lsbs = cameraFrameLsbs(new Uint8ClampedArray([1, 0, 3, 255, 2, 5, 0, 255]));
    ck('two pixels pack into one byte', lsbs.length === 1);
    ck('R,G,B low bits, LSB first, alpha skipped', lsbs[0] === 0b010101, lsbs[0].toString(2));
    const big = cameraFrameLsbs(new Uint8ClampedArray(64 * 64 * 4).fill(255));
    ck('64×64 frame → 1536 bytes', big.length === 1536);
    ck('alpha-only 255 frame with RGB 0 gives zero bits',
        cameraFrameLsbs(new Uint8ClampedArray(64 * 64 * 4).map((_, i) => (i % 4 === 3 ? 255 : 0))).every(b => b === 0));
}

console.log('\n4. Camera credit');
{
    const a = new Uint8Array(randomBytes(1536)), b = new Uint8Array(randomBytes(1536));
    ck('no previous frame → 0', cameraFrameCredit(a, null) === 0);
    ck('changing noisy frames → 4', cameraFrameCredit(b, a) === 4);
    ck('identical frame → 0', cameraFrameCredit(a, a.slice()) === 0);
    const nearly = a.slice(); for (let i = 0; i < 10; i++) nearly[i] ^= 1;   // 10 of 12288 bits
    ck('under 1% of bits changed → 0', cameraFrameCredit(nearly, a) === 0);
    ck('all-zero frame → 0', cameraFrameCredit(new Uint8Array(1536), a) === 0);
    ck('all-one frame → 0', cameraFrameCredit(new Uint8Array(1536).fill(255), a) === 0);
    ck('size mismatch → 0', cameraFrameCredit(a, b.subarray(0, 100)) === 0);
}

console.log('\n5. Credits');
ck('no digital-dice credit', !('digitalDice' in ENTROPY_CREDIT));
ck('mouse credit 0.25', ENTROPY_CREDIT.mouseSample === 0.25);
ck('mouse may fill half the target', MOUSE_SHARE_MAX === 0.5);
ck('mouse credit while under the cap', mouseCredit(0, 128) === 0.25 && mouseCredit(63.75, 128) === 0.25);
ck('mouse credit tops up to the cap exactly', mouseCredit(63.9, 128) > 0 && Math.abs(63.9 + mouseCredit(63.9, 128) - 64) < 1e-9);
ck('no mouse credit at or over the cap', mouseCredit(64, 128) === 0 && mouseCredit(100, 128) === 0 && mouseCredit(128, 256) === 0);
{
    let bits = 0, n = 0;
    while (true) { const c = mouseCredit(bits, 256); if (!c) break; bits += c; n++; }
    ck('24 words: 512 samples reach the mouse cap of 128 bits', n === 512 && bits === 128, `${n} samples, ${bits} bits`);
}
ck('dice credit log2(6)', ENTROPY_CREDIT.diceRoll === Math.log2(6));
ck('camera credit 4 per frame', ENTROPY_CREDIT.cameraFrame === 4);
ck('credits are frozen', Object.isFrozen(ENTROPY_CREDIT));

console.log('\n6. Playing cards');
{
    ck('52 cards: 13 ranks × 4 suits', DECK_SIZE === 52 && CARD_RANKS.length * CARD_SUITS.length === 52);
    ck('ranks from keys (case-insensitive)', ['a', 'A', '2', '9', 't', 'j', 'q', 'K'].map(cardRankFromKey).join('') === 'AA29TJQK');
    ck('0 means ten', cardRankFromKey('0') === 'T');
    ck('1, 10, X and suits are not ranks', ['1', '10', 'X', 'S', 'H', 'D', 'C', ' '].every(k => cardRankFromKey(k) === null));
    ck('suits from keys (case-insensitive)', ['s', 'H', 'd', 'C'].map(cardSuitFromKey).join('') === 'SHDC');
    ck('other keys are not suits', ['A', 'X', '1', 'K'].every(k => cardSuitFromKey(k) === null));
    ck('labels', cardLabel('AS') === 'A\u2660' && cardLabel('TH') === '10\u2665' && cardLabel('KD') === 'K\u2666' && cardLabel('2C') === '2\u2663');
    ck('first card log2(52)', cardCredit(0) === Math.log2(52));
    ck('second card log2(51)', cardCredit(1) === Math.log2(51));
    ck('last card is forced: 0 bits', cardCredit(51) === 0);
    ck('no credit past the deck', cardCredit(52) === 0 && cardCredit(60) === 0);
    let deck = 0; for (let i = 0; i < 52; i++) deck += cardCredit(i);
    let lf = 0; for (let k = 2; k <= 52; k++) lf += Math.log2(k);
    ck('full deck = log2(52!) ≈ 225.58 bits', Math.abs(deck - lf) < 1e-9 && Math.abs(deck - 225.581) < 0.001, deck);
}

console.log('\n7. boot.html wiring');
{
    const html = readFileSync(new URL('./boot.html', import.meta.url), 'utf8');
    const entry = readFileSync(new URL('./boot-entry.js', import.meta.url), 'utf8');
    const fn = (name) => {
        const start = html.indexOf(name);
        if (start < 0) return '';
        const next = html.indexOf('\nfunction ', start + 10), nextAsync = html.indexOf('\nasync function ', start + 10);
        const end = Math.min(...[next, nextAsync].filter(i => i > 0));
        return html.slice(start, end);
    };
    ck('boot-entry.js loads the module', entry.includes("import './shared/entropy-sources.js'"));
    ck('mode toggle and verification panel exist',
        html.includes('id="eob-mode-mixed"') && html.includes('id="eob-mode-verifiable"') && html.includes('id="eob-mode-desc-verifiable"'));
    ck('Digital Dice card and function are gone',
        !html.includes('eob_rollDigitalDice') && !html.includes('eob-card-digital') && !html.includes('eob-digital-count') && !html.includes('_eobDigitalCount'));
    const wiggle = fn('function eob_handleWiggle');
    ck('mouse uses the capped credit', wiggle.includes('ES.mouseCredit(_eobMouseBits, _targetEntropyBits)') && wiggle.includes('_eobMouseBits += credit'));
    ck('mouse samples record fine timing', wiggle.includes('performance.now()') && wiggle.includes('e.timeStamp'));
    ck('meter and button use the capped count', fn('function eob_updateMeter').includes('_eobCountedBits()') && fn('function _eobCanForge').includes('_eobCountedBits() >= _targetEntropyBits'));
    ck('fallback credit matches the module', html.includes('{ diceRoll: Math.log2(6), mouseSample: 0.25, cameraFrame: 4 }'));
    ck('every reset clears the mouse credit', (html.match(/\n {4}_eobMouseBits = 0;/g) || []).length === 3);
    const bar = html.slice(html.indexOf('id="eob-meter-bar"'), html.indexOf('<!-- Input methods'));
    ck('the meter and Generate Seed share one bar above the sources', ['id="eob-meter-fill"', 'id="eob-meter-bits"', 'id="eob-meter-pct"', 'id="eob-forge-hint"', 'id="eob-forge-btn"'].every(x => bar.includes(x)));
    ck('the bar sticks to the top while the sources scroll', /\.eob-meter-bar \{[^}]*position: sticky;[^}]*top: 0;/.test(html));
    ck('the pool hash and raw pool are folded into one closed section', /<details id="eob-pool-wrap"[^>]*>[\s\S]*?id="eob-hash-display"[\s\S]*?id="eob-pool-raw"[\s\S]*?<\/details>/.test(html));
    const mouseCard = fn('function _eobRenderMouse');
    ck('the mouse card shows its bits out of half the target', html.includes('id="eob-wiggle-bits"') && mouseCard.includes('_targetEntropyBits / 2')
        && mouseCard.includes("Math.min(_eobMouseBits, cap)) + ' / ' + cap"));
    ck('the mouse card says when the mouse has added all it can', html.includes('id="eob-wiggle-full"') && mouseCard.includes('full.hidden = _eobMouseBits < cap'));
    ck('the meter refreshes the mouse card', fn('function eob_updateMeter').includes('_eobRenderMouse();'));
    ck('both reset paths clear the text in the mouse zone', ['function eob_init', 'function eob_clearAll'].every(n => fn(n).includes("textContent = 'Move cursor here'")));
    const cam = fn('async function eob_captureVideoNoise');
    ck('the camera is turned off after every capture', /\} finally \{\s*_eobStopCamera\(\);/.test(cam));
    ck('a press during a capture is ignored', cam.includes('if (_eobCamBusy) return;') && cam.includes("camBtn.disabled = true"));
    ck('_eobStopCamera stops every track and hides the preview', fn('function _eobStopCamera').includes('t.stop()') && fn('function _eobStopCamera').includes("video.style.display = 'none'"));
    ck('leaving, resetting and switching modes stop the camera', ['function eob_cleanup', 'function eob_init', 'function eob_setEntropyMode'].every(n => fn(n).includes('_eobStopCamera()')));
    ck('camera samples noise bits, not every 17th byte', cam.includes('cameraFrameLsbs') && cam.includes('cameraFrameCredit') && !cam.includes('i += 17'));
    const dice = fn('function eob_handleDiceKey');
    ck('Backspace undoes a roll', dice.includes("'Backspace'") && dice.includes('_eobDiceRolls.pop()'));
    ck('verifiable mode stops at the needed roll count', dice.includes('_eobRollsNeeded()'));
    ck('Playing Cards card exists', html.includes('id="eob-card-cards"') && html.includes('onkeydown="eob_handleCardKey(event)"') && html.includes('onclick="eob_newDeck()"'));
    const cards = fn('function eob_handleCardKey');
    ck('cards credit log2(cards left) and refuse duplicates', cards.includes('ES.cardCredit(_eobDeckCards.length)') && cards.includes('_eobDeckCards.indexOf(code) !== -1'));
    ck('cards stop at 52 per deck', cards.includes('_eobDeckCards.length >= ES.DECK_SIZE'));
    ck('Backspace undoes a card and its credit', cards.includes('_eobDeckCards.pop()') && cards.includes('_eobEstimatedBits - ES.cardCredit(_eobDeckCards.length)'));
    ck('cards are hidden in Verifiable mode', fn('function eob_setEntropyMode').includes("'eob-card-cards'"));
    ck('both reset paths clear the deck', ['function eob_init', 'function eob_clearAll'].every(n => fn(n).includes('_eobDeckCards = [];') && fn(n).includes('_eobRenderCards();')));
    const forge = fn('async function eob_forgeSeed');
    const verifiableBranch = forge.slice(forge.indexOf('if (_eobVerifiable)'), forge.indexOf('BYOE discipline'));
    ck('forge gate uses _eobCanForge', forge.includes('if (!_eobCanForge()) return;'));
    ck('verifiable forge uses diceRollsToEntropy', verifiableBranch.includes('diceRollsToEntropy(_eobDiceRolls'));
    ck('verifiable forge skips the CSPRNG mix', !verifiableBranch.includes('getRandomValues') && !verifiableBranch.includes('^'));
    ck('mixed forge hashes the pool with a checked device draw (the one the preview used, else a fresh one)',
        forge.includes('Mix.mixWithDeviceRandom(hashArray, entropyLength, _eobPreviewDevice ? { deviceBytes: _eobPreviewDevice } : undefined)')
        && html.includes('await window.SKEntropyMix.drawCheckedRandom(32)'));
    ck('mixed forge no longer XORs', !forge.includes('^ sysEntropy') && !forge.includes('getRandomValues'));
    // Review G6 (Dec 2026): the old BYOE path XORed typed text with a raw,
    // unchecked getRandomValues draw, and the one-click paths fell back to
    // a raw draw. Both are gone: a new seed is the Forge's or the checked draw.
    const bootJs = readFileSync(new URL('./shared/boot.js', import.meta.url), 'utf8');
    ck('no BYOE code left (typed text XORed with a raw draw)',
        !/userEntropyBytes|userBytes|_byoe|doGenerate\(|_ephemeralGenerateAndCommit|byoe-/.test(html) && !/userEntropyBytes/.test(bootJs), '');
    ck('no raw-draw fallback for a new seed: no bip39.generateMnemonic, the one-click and Temporary Session paths refuse instead',
        !/bip39\.generateMnemonic\(/.test(html) && !/_eobEntropyMode = 'plain'/.test(html)
        && (html.match(/if \(typeof window\.generateHardenedEntropy !== 'function'\) throw new Error\('Seed generation stopped: the checked random number source/g) || []).length === 3);
    ck('shared/boot.js generateMasterSeed takes only the word count and uses the checked draw',
        /async function generateMasterSeed\(strength = 256\) \{[\s\S]{0,600}?await generateHardenedEntropy\(strength \/ 8\)/.test(bootJs));
    ck('mixed forge empties the pool afterwards', forge.includes('_eobResetCollection();'));
    const resetFn = fn('function _eobResetCollection');
    ck('_eobResetCollection clears pool, credits, rolls, cards and mouse',
        ['_activeEntropyPool = \'\';', '_eobEstimatedBits = 0;', '_eobDiceRolls = [];', '_eobDeckCards = [];', '_eobMouseBits = 0;', 'eob_updateMeter();'].every((x) => resetFn.includes(x)));
    const canForge = fn('function _eobCanForge');
    ck('verifiable needs exactly the roll count', canForge.includes('_eobDiceRolls.length !== _eobRollsNeeded()) return false'));
    ck('verifiable refuses a pattern and needs confirmation for unusual rolls',
        canForge.includes("gate.id === 'block') return false") && canForge.includes("gate.id === 'confirm'") && canForge.includes('eob-dice-confirm-check'));
    ck('confirmation box exists', html.includes('id="eob-dice-confirm"') && html.includes('id="eob-dice-confirm-check"'));
    ck('roll counts in boot.html match the module (50 / 99)', fn('function _eobRollsNeeded').includes('? 50 : 99'));
    ck('eob_init resets to Mixed', fn('function eob_init').includes("eob_setEntropyMode('mixed')"));
    // Every Entropy Generator function must still parse (a stray quote in a
    // string breaks the whole inline script, and eob_init with it).
    for (const name of ['function eob_init', 'function eob_setEntropyMode', 'function _eobVerifiableGate', 'function _eobCountedBits', 'function _eobCanForge', 'function _eobResetCollection', 'function eob_renderDiceFairness', 'function eob_updateMeter',
        'function eob_handleDiceKey', 'function _eobRenderCards', 'function eob_handleCardKey', 'function eob_newDeck', 'function eob_handleWiggle', 'async function eob_captureVideoNoise', 'async function eob_forgeSeed']) {
        let ok = true, err = '';
        try { new Function(fn(name).replace(/^async function/, 'return async function').replace(/^function/, 'return function')); } catch (e) { ok = false; err = e.message; }
        ck(`${name.replace(/^(async )?function /, '')} parses`, ok, err);
    }
    ck('meter says "bits from you"', fn('function eob_updateMeter').includes("bits from you"));
}

console.log('\n8. Draw Your Own Words (final word)');
{
    const WL = bip39.wordlists.english;
    const html = readFileSync(new URL('./boot.html', import.meta.url), 'utf8');
    const fn = (name) => {
        const start = html.indexOf(name);
        if (start < 0) return '';
        const next = html.indexOf('\nfunction ', start + 10), nextAsync = html.indexOf('\nasync function ', start + 10);
        const end = Math.min(...[next, nextAsync].filter(i => i > 0));
        return html.slice(start, end);
    };
    const idxBits = (ws) => ws.map((w) => WL.indexOf(w).toString(2).padStart(11, '0')).join('');
    // SeedSigner's calculate_checksum, re-done independently: the drawn
    // words, then the last word's index = flips padded with zeros to 11
    // bits; read the first 128 / 256 bits as entropy and let BIP-39 rewrite
    // the checksum.
    const seedSignerFinal = (ws, flips) => {
        const bits = idxBits(ws) + flips.padEnd(11, '0');
        const ent = bits.slice(0, ws.length === 11 ? 128 : 256);
        const hex = ent.match(/.{4}/g).map((b) => parseInt(b, 2).toString(16)).join('');
        return bip39.entropyToMnemonic(hex);
    };
    ck('flips: 7 for 12 words, 3 for 24', FINAL_WORD_FLIPS[12] === 7 && FINAL_WORD_FLIPS[24] === 3 && finalWordFlipsNeeded(12) === 7 && finalWordFlipsNeeded(24) === 3);
    const w11 = 'crawl focus rescue cable view pledge rather dinner cousin unfair day'.split(' ');
    const w23 = 'bubble father debate ankle injury fence mesh evolve section wet coyote violin pyramid flower rent arrow round clutch myth safe base skin mobile'.split(' ');
    for (const [ws, flips] of [[w11, '1011001'], [w11, '0000000'], [w11, '1111111'], [w23, '101'], [w23, '000'], [w23, '111']]) {
        const m = words(finalWordEntropy(ws, flips, WL));
        const parts = m.split(' ');
        const n = ws.length + 1;
        ck(`${n} words, flips ${flips}: valid and starts with the drawn words`, bip39.validateMnemonic(m) && parts.slice(0, -1).join(' ') === ws.join(' '), m);
        const last = WL.indexOf(parts[n - 1]);
        ck(`  last word's top bits are the flips`, (last >> (11 - flips.length)) === parseInt(flips, 2));
        ck(`  same as SeedSigner's calculation`, m === seedSignerFinal(ws, flips), seedSignerFinal(ws, flips));
    }
    // SeedSigner tests/test_mnemonic_generation.py: the default final word
    // ("abandon", index 0) is the same as finalizing with zeros.
    ck('all tails = SeedSigner "Finalize with zeros" (12)', words(finalWordEntropy(w11, '0000000', WL)) === seedSignerFinal([...w11], '0'));
    ck('all tails = SeedSigner "Finalize with zeros" (24)', words(finalWordEntropy(w23, '000', WL)) === seedSignerFinal([...w23], '0'));
    // Random round trips against the bip39 package.
    let rt = true;
    for (let k = 0; k < 300; k++) {
        const n = k % 2 ? 24 : 12;
        const m = bip39.entropyToMnemonic(randomBytes(n === 12 ? 16 : 32).toString('hex')).split(' ');
        const li = WL.indexOf(m[n - 1]);
        const flips = (li >> (n === 12 ? 4 : 8)).toString(2).padStart(finalWordFlipsNeeded(n), '0');
        if (words(finalWordEntropy(m.slice(0, -1), flips, WL)) !== m.join(' ')) { rt = false; break; }
    }
    ck('300 random seeds: their words and the top bits of the last word give the same seed back', rt);
    ck('array flips and string flips agree', Buffer.from(finalWordEntropy(w11, ['1', '0', '1', '1', '0', '0', '1'], WL)).equals(Buffer.from(finalWordEntropy(w11, '1011001', WL))));
    ck('words are trimmed and lower-cased', words(finalWordEntropy(w11.map((w) => ' ' + w.toUpperCase()), '0000000', WL)) === words(finalWordEntropy(w11, '0000000', WL)));
    const throws = (f) => { try { f(); return false; } catch { return true; } };
    ck('refuses 10 words', throws(() => finalWordEntropy(w11.slice(1), '0000000', WL)));
    ck('refuses 12 words', throws(() => finalWordEntropy([...w11, 'abandon'], '0000000', WL)));
    ck('refuses a word not in the list', throws(() => finalWordEntropy([...w11.slice(1), 'bitcoinz'], '0000000', WL)));
    ck('refuses 6 or 8 flips for 12 words', throws(() => finalWordEntropy(w11, '000000', WL)) && throws(() => finalWordEntropy(w11, '00000000', WL)));
    ck('refuses 7 flips for 24 words', throws(() => finalWordEntropy(w23, '0000000', WL)));
    ck('refuses flips other than 0 / 1', throws(() => finalWordEntropy(w11, '10H1001', WL)));

    console.log('   pattern check');
    ck('a real-looking draw passes', drawnWordsGate(w11, WL).id === 'ok' && drawnWordsGate(w23, WL).id === 'ok');
    ck('four neighbouring words in a row are refused', drawnWordsGate(['abandon', 'ability', 'able', 'about', ...w11.slice(4)], WL).id === 'block');
    ck('...going backwards too', drawnWordsGate([...w11.slice(0, 7), 'about', 'able', 'ability', 'abandon'], WL).id === 'block');
    ck('three neighbours are allowed', drawnWordsGate(['abandon', 'ability', 'able', ...w11.slice(3)], WL).id === 'ok');
    ck('a word drawn three times is refused', drawnWordsGate(['zoo', 'zoo', 'zoo', ...w11.slice(3)], WL).id === 'block');
    ck('a word drawn twice is allowed', drawnWordsGate(['zoo', 'zoo', ...w11.slice(2)], WL).id === 'ok');
    ck('words in alphabetical order are refused', drawnWordsGate([...w11].sort(), WL).id === 'block');
    ck('the reason is given', drawnWordsGate(['zoo', 'zoo', 'zoo', ...w11.slice(3)], WL).reasons.join().includes('"zoo" is drawn 3 times'));
    // A fair draw is rarely refused: about 1 in 28,000 draws of 11 words has
    // one word three times. The draws come from a fixed SHA-256 stream, so
    // this check gives the same answer on every run (with truly random draws
    // it failed about one run in 14).
    let refused = 0;
    for (let k = 0; k < 2000; k++) {
        const h = createHash('sha256').update('drawn-words-gate ' + k).digest();
        const ws = Array.from({ length: 11 }, (_, j) => WL[h.readUInt16BE(2 * j) & 2047]);
        if (drawnWordsGate(ws, WL).id !== 'ok') refused++;
    }
    ck('2000 fair 11-word draws (fixed stream): none refused', refused === 0, refused + ' refused');

    console.log('   boot.html wiring');
    ck('mode button and panel exist', html.includes('id="eob-mode-words"') && html.includes("eob_setEntropyMode('words')") && html.includes('id="eob-mode-desc-words"'));
    ck('panel says Heads = 1, Tails = 0 and names SeedSigner\'s menu', html.includes('Heads = 1, Tails = 0') && html.includes('Calc 12th/24th word'));
    ck('words card, flips input and confirm box exist', html.includes('id="eob-card-words"') && html.includes('onkeydown="eob_handleFlipKey(event)"') && html.includes('id="eob-words-confirm-check"'));
    const setMode = fn('function eob_setEntropyMode');
    ck('words mode hides the dice and Mixed cards and shows the words card',
        setMode.includes("var diceCard = document.getElementById('eob-card-dice');") && setMode.includes('diceCard.hidden = _eobWordsMode') && setMode.includes("getElementById('eob-card-words').hidden = !_eobWordsMode") && setMode.includes('el.hidden = !mixed'));
    const canF = fn('function _eobCanForge');
    ck('forge needs every word, every flip, no pattern and the confirmation',
        canF.includes('st.filled !== st.needed') && canF.includes('st.flips !== st.flipsNeeded') && canF.includes("st.gate.id !== 'ok'") && canF.includes('eob-words-confirm-check'));
    const forge8 = fn('async function eob_forgeSeed');
    const wordsBranch = forge8.slice(forge8.indexOf('if (_eobWordsMode)'), forge8.indexOf('if (_eobVerifiable)'));
    ck('words forge uses finalWordEntropy and mixes nothing in', wordsBranch.includes('finalWordEntropy(st.words') && !wordsBranch.includes('getRandomValues') && !wordsBranch.includes('mixWithDeviceRandom'));
    ck('flip keys: H / 1 heads, T / 0 tails, Backspace undoes', (() => { const f = fn('function eob_handleFlipKey'); return f.includes("k === 'h' || k === '1' ? '1' : '0'") && f.includes('_eobFlips.pop()'); })());
    ck('a new word or flip needs confirming again', fn('function eob_handleFlipKey').includes('ack.checked = false') && fn('function _eobBuildWordBoxes').includes('ack.checked = false'));
    ck('Back / cancel and Reset Tool clear the drawn words and flips', fn('function eob_cancel').includes('_eobClearWords();') && fn('function eob_clearAll').includes('_eobClearWords();'));
    ck('the setup wizard has a way back: a Back to Welcome button shown only in full-screen setup, which runs eob_cancel',
        html.includes('id="eob-back-btn" onclick="eob_cancel()"') && /\.eob-back-btn \{ display: none;[^}]*\}\s*body\.onboarding-forge \.eob-back-btn \{ display: inline-flex; \}/.test(html));
    ck('Back clears everything collected (pool, rolls, cards, mouse, camera, drawn words)', fn('function eob_cancel').includes('_eobResetCollection();') && fn('function eob_cancel').includes('_eobClearWords();'));
    ck('after a seed is made in a Temporary Session, the backup screen has a way out (Leave Without Keeping This Seed → Discard and Lock)',
        html.includes('id="backup-ephemeral-exit"') && html.includes('onclick="backup_exitConfirm()"') && fn('function transitionToBackup').includes('_bExit.hidden = !_isEphemeralBoot()'));
    ck('…which only locks in a Temporary Session, after clearing the words from the page', fn('function backup_exitConfirm').includes('if (!_isEphemeralBoot()) return;') && fn('function backup_exitConfirm').includes("grid.innerHTML = ''") && fn('function backup_exitConfirm').includes('vaultLock();'));
    ck('eob_init resets words mode', fn('function eob_init').includes('_eobWordsMode = false;') && fn('function eob_init').includes('_eobFlips = [];'));
    for (const name of ['function eob_setWordCount', 'function _eobBuildWordBoxes', 'function _eobRenderFlips', 'function eob_handleFlipKey', 'function _eobWordsState', 'function _eobClearWords', 'function _eobUpdateWordsMeter']) {
        let ok = true, err = '';
        try { new Function(fn(name).replace(/^function/, 'return function')); } catch (e) { ok = false; err = e.message; }
        ck(`${name.replace(/^function /, '')} parses`, ok, err);
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
