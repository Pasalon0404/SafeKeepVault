/**
 * entropy-preview.js — the seed words so far, while the Entropy Generator collects.
 *
 * As the meter fills, the Entropy Generator shows the seed the user would get
 * if they stopped right now, a share of its words at a time: at 10% of a
 * 24-word seed, the first 2 words; at 80%, the first 19. Every roll, card or
 * mouse movement changes all of them, because each is worked out from a hash
 * of everything added so far.
 *
 * The preview is the real seed, not a show:
 *   - Verifiable dice: SHA-256 of the rolls so far, the same as the finished
 *     seed (diceRollsToEntropy), which is what SeedSigner and COLDCARD compute.
 *   - Mixed: the same mix as the finished seed (mixWithDeviceRandom), with the
 *     device's random draw taken once when collecting starts and kept until the
 *     seed is made, so the words on screen are the words you get.
 *
 * Never the last word: it holds the checksum, so what's on screen before the
 * seed is made is always an incomplete phrase no wallet accepts. The last word
 * appears only on the result, after the tool's own checks (enough entropy, the
 * dice fairness check) have passed. Drawn Words mode has no preview: the user
 * types the words in.
 *
 * Exposed as ES module exports (for tests) and on window.EntropyPreview.
 */
import { mixWithDeviceRandom } from './entropy-harden.js';

/** How many words to show at `pct` percent of the meter: a share of them, never the last. */
export function wordsToShow(pct, words) {
    const p = Number(pct);
    if (!(p > 0)) return 0;
    return Math.max(0, Math.min(words - 1, Math.floor((Math.min(p, 100) / 100) * words)));
}

/**
 * The entropy of the seed as it stands, or null when nothing has been added.
 *   { mode: 'verifiable', rolls, words }        rolls: array or string of 1-6
 *   { mode: 'mixed', pool, device, words }      pool: the text pool; device: 32 bytes
 */
export async function previewEntropy(opts) {
    const words = opts.words === 12 ? 12 : 24;
    const len = words === 12 ? 16 : 32;
    if (opts.mode === 'verifiable') {
        const text = Array.isArray(opts.rolls) ? opts.rolls.join('') : String(opts.rolls || '');
        if (!text || !/^[1-6]+$/.test(text)) return null;
        const data = new TextEncoder().encode(text);
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
        data.fill(0);
        const out = digest.slice(0, len);
        digest.fill(0);
        return out;
    }
    if (opts.mode === 'mixed') {
        if (!opts.pool) return null;
        if (!opts.device || opts.device.length !== 32) throw new Error('previewEntropy: the device draw must be 32 bytes');
        const data = new TextEncoder().encode(opts.pool);
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
        data.fill(0);
        const out = await mixWithDeviceRandom(digest, len, { deviceBytes: opts.device });
        digest.fill(0);
        return out;
    }
    return null;
}

/**
 * The words to put on screen: an array as long as the seed, with the words
 * not yet shown as null. `toMnemonic(entropy)` turns entropy into the phrase
 * (bip39.entropyToMnemonic with the English list).
 */
export async function previewWords(opts, pct, toMnemonic) {
    const words = opts.words === 12 ? 12 : 24;
    const out = new Array(words).fill(null);
    const shown = wordsToShow(pct, words);
    if (!shown) return { words: out, shown: 0 };
    const entropy = await previewEntropy(opts);
    if (!entropy) return { words: out, shown: 0 };
    let phrase;
    try { phrase = String(toMnemonic(entropy)).split(' '); } finally { entropy.fill(0); }
    for (let i = 0; i < shown; i++) out[i] = phrase[i];
    phrase.fill('');
    return { words: out, shown };
}

if (typeof window !== 'undefined') {
    window.EntropyPreview = { wordsToShow, previewEntropy, previewWords };
}
