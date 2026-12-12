/**
 * bip138.js — encrypted backups of wallet descriptors (BIP-138, draft
 * v0.1.3, "Compact Encryption Scheme for Non-seed Wallet Data").
 * DESCRIPTOR_BACKUP_DESIGN.md.
 *
 * Pure functions, no screen. A backup can be opened by anyone who holds one
 * of the descriptor's eligible xpubs (the x-only key of its root), and by
 * no one else:
 *   s   = tagged_hash("BIP138_DECRYPTION_SECRET", p1 | … | pn)   (sorted)
 *   c_i = s ⊕ tagged_hash("BIP138_INDIVIDUAL_SECRET", p_i)        (stored)
 * The payload is encrypted with ChaCha20-Poly1305 under s.
 *
 * Never put private key material in a backup: recipientKeys() refuses a
 * descriptor that holds an xprv, tprv or WIF.
 */
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { createBase58check } from '@scure/base';

const b58c = createBase58check(sha256);
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

export const MAGIC = enc.encode('BIP138');
export const VERSION = 1;
export const CHACHA20_POLY1305 = 1;
export const BIP380 = 380;
export const NUMS_X = '50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0';

// ---- small helpers ----
export const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const unhex = (h) => {
    if (typeof h !== 'string' || h.length % 2 || /[^0-9a-fA-F]/.test(h)) throw new Error('bad hex');
    const out = new Uint8Array(h.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
    return out;
};
const concat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
};
const cmp = (a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
    return a.length - b.length;
};
const eq = (a, b) => cmp(a, b) === 0;
export function taggedHash(tag, msg) {
    const t = sha256(enc.encode(tag));
    return sha256(concat(t, t, msg));
}
const xor = (a, b) => a.map((x, i) => x ^ b[i]);

// Bitcoin compact size.
export function compactSize(n) {
    if (n < 0xfd) return Uint8Array.of(n);
    if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, n >> 8);
    if (n <= 0xffffffff) return Uint8Array.of(0xfe, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff);
    throw new Error('too large');
}
function readCompactSize(b, o) {
    if (o >= b.length) throw new Error('truncated');
    const f = b[o];
    if (f < 0xfd) return [f, o + 1];
    if (f === 0xfd) { if (o + 3 > b.length) throw new Error('truncated'); return [b[o + 1] | (b[o + 2] << 8), o + 3]; }
    if (f === 0xfe) { if (o + 5 > b.length) throw new Error('truncated'); return [(b[o + 1] | (b[o + 2] << 8) | (b[o + 3] << 16)) + b[o + 4] * 2 ** 24, o + 5]; }
    throw new Error('length too large');
}

// ---- secrets ----
/** x-only keys (32 bytes each, any order) → { secret, individual: [..] } (individual in the keys' sorted order). */
export function secretsFor(xonlyKeys) {
    if (!xonlyKeys.length) throw new Error('no keys');
    const keys = [...xonlyKeys].sort(cmp).filter((k, i, a) => i === 0 || !eq(k, a[i - 1]));
    const s = taggedHash('BIP138_DECRYPTION_SECRET', concat(...keys));
    return { secret: s, keys, individual: keys.map((p) => xor(s, taggedHash('BIP138_INDIVIDUAL_SECRET', p))) };
}

/** A 33-byte compressed or 32-byte x-only key → 32-byte x-only. */
export function xonly(key) {
    if (key.length === 32) return key;
    if (key.length === 33 || key.length === 65) return key.subarray(1, 33);
    throw new Error('not a public key');
}

// ---- derivation paths ----
export function parsePath(p) {
    const parts = p.trim().replace(/^m\/?/, '').split('/').filter(Boolean);
    return parts.map((c) => {
        const h = /['hH]$/.test(c);
        const n = Number(c.replace(/['hH]$/, ''));
        if (!Number.isInteger(n) || n < 0 || n > 0x7fffffff) throw new Error('bad path');
        return (h ? n + 0x80000000 : n) >>> 0;
    });
}
export const formatPath = (kids) => 'm' + kids.map((k) => '/' + (k >= 0x80000000 ? (k - 0x80000000) + "'" : k)).join('');
function encodeOnePath(kids) {
    if (!kids.length || kids.length > 255) throw new Error('bad path length');
    const out = new Uint8Array(1 + 4 * kids.length);
    out[0] = kids.length;
    kids.forEach((k, i) => { out[1 + 4 * i] = k >>> 24; out[2 + 4 * i] = (k >>> 16) & 0xff; out[3 + 4 * i] = (k >>> 8) & 0xff; out[4 + 4 * i] = k & 0xff; });
    return out;
}
export function encodeDerivationPaths(paths) {
    const encd = paths.map((p) => encodeOnePath(typeof p === 'string' ? parsePath(p) : p)).sort(cmp)
        .filter((x, i, a) => i === 0 || !eq(x, a[i - 1]));
    if (encd.length > 255) throw new Error('too many paths');
    return concat(Uint8Array.of(encd.length), ...encd);
}
function decodeDerivationPaths(b, o) {
    if (o >= b.length) throw new Error('truncated');
    const n = b[o++];
    const out = [];
    for (let i = 0; i < n; i++) {
        if (o >= b.length) throw new Error('truncated');
        const c = b[o++];
        if (!c || o + 4 * c > b.length) throw new Error('bad path');
        const kids = [];
        for (let j = 0; j < c; j++, o += 4) kids.push(((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
        out.push(kids);
    }
    return [out, o];
}

// ---- individual secrets ----
export function encodeIndividualSecrets(secrets) {
    const s = secrets.map((x) => (typeof x === 'string' ? unhex(x) : x)).sort(cmp).filter((x, i, a) => i === 0 || !eq(x, a[i - 1]));
    if (!s.length || s.length > 255) throw new Error('need 1 to 255 secrets');
    return concat(Uint8Array.of(s.length), ...s);
}

// ---- content types and payload ----
export function contentType(t) {
    if (t.bip !== undefined) return Uint8Array.of(1, t.bip >> 8, t.bip & 0xff);
    if (t.vendor) return concat(Uint8Array.of(2), compactSize(t.vendor.length), t.vendor);
    if (t.string) return Uint8Array.of(3, 0);
    throw new Error('unknown content type');
}
/** Parse one CONTENT_TYPE at o → [{ type, bip?, params? }, next]. */
export function parseContentType(b, o) {
    if (o >= b.length) throw new Error('truncated');
    const type = b[o++];
    if (type === 0) return [{ type: 0 }, o];
    if (type >= 0x80) throw new Error('unsupported content type');
    if (type === 1) {
        if (o + 2 > b.length) throw new Error('truncated');
        return [{ type, bip: (b[o] << 8) | b[o + 1] }, o + 2];
    }
    let len;
    [len, o] = readCompactSize(b, o);
    if (o + len > b.length) throw new Error('type length exceeds payload');
    if (type === 3 && len !== 0) throw new Error('string type takes no parameters');
    return [{ type, params: b.subarray(o, o + len) }, o + len];
}
export function encodePayload(items) {
    if (!items.length) throw new Error('empty payload');
    return concat(...items.map((it) => concat(contentType(it.type), compactSize(it.content.length), it.content)));
}
export function parsePayload(b) {
    const items = [];
    let o = 0;
    while (o < b.length) {
        let t;
        [t, o] = parseContentType(b, o);
        if (t.type === 0) break;
        let len;
        [len, o] = readCompactSize(b, o);
        if (o + len > b.length) throw new Error('content exceeds payload');
        items.push({ ...t, content: b.subarray(o, o + len) });
        o += len;
    }
    if (!items.length) throw new Error('empty payload');
    return items;
}

// ---- encryption ----
export function encrypt(plaintext, secret, nonce) {
    if (!plaintext.length) throw new Error('empty payload');
    if (nonce.every((x) => x === 0)) throw new Error('all-zero nonce');
    return chacha20poly1305(secret, nonce).encrypt(plaintext);
}
export function decrypt(ciphertext, secret, nonce) {
    if (nonce.every((x) => x === 0)) throw new Error('all-zero nonce');
    return chacha20poly1305(secret, nonce).decrypt(ciphertext);
}

// ---- complete backups ----
/**
 * Assemble a backup.
 *   xonlyKeys: the recipients; items: [{ type, content }];
 *   opts.paths: derivation paths to store; opts.decoys (tests), opts.nonce (tests),
 *   opts.random(n) → Uint8Array (default: crypto.getRandomValues).
 */
export function encodeBackup(xonlyKeys, items, opts = {}) {
    const random = opts.random || ((n) => crypto.getRandomValues(new Uint8Array(n)));
    const { secret, individual } = secretsFor(xonlyKeys);
    let decoys = opts.decoys;
    if (!decoys) {
        let bucket = 5;
        while (bucket < individual.length) bucket *= 2;
        bucket = Math.min(bucket, 255);
        decoys = [];
        while (individual.length + decoys.length < bucket) decoys.push(random(32));
    }
    let nonce = opts.nonce;
    if (!nonce) do { nonce = random(12); } while (nonce.every((x) => x === 0));
    const ct = encrypt(encodePayload(items), secret, nonce);
    // Paths on the BIP's common list are tried anyway when opening: storing
    // them would only tell a stranger more about the wallet.
    const common = new Set(commonPaths().map((p) => formatPath(parsePath(p))));
    const paths = (opts.paths || []).map((p) => (typeof p === 'string' ? parsePath(p) : p)).filter((k) => !common.has(formatPath(k)));
    return concat(MAGIC, Uint8Array.of(VERSION), encodeDerivationPaths(paths),
        encodeIndividualSecrets([...individual, ...decoys.map((d) => (typeof d === 'string' ? unhex(d) : d))]),
        Uint8Array.of(CHACHA20_POLY1305), nonce, compactSize(ct.length), ct);
}

/** Read a backup's plaintext parts (no key needed). */
export function parseBackup(b) {
    if (!(b instanceof Uint8Array) || b.length < 8 || !eq(b.subarray(0, 6), MAGIC)) throw new Error('not a BIP-138 backup');
    if (b[6] !== VERSION) throw new Error('unsupported version ' + b[6]);
    let o = 7, paths;
    [paths, o] = decodeDerivationPaths(b, o);
    if (o >= b.length) throw new Error('truncated');
    const n = b[o++];
    if (!n || o + 32 * n > b.length) throw new Error('bad secrets');
    const secrets = [];
    for (let i = 0; i < n; i++, o += 32) secrets.push(b.subarray(o, o + 32));
    if (o >= b.length || b[o] !== CHACHA20_POLY1305) throw new Error('unsupported encryption');
    o++;
    if (o + 12 > b.length) throw new Error('truncated');
    const nonce = b.subarray(o, o + 12);
    o += 12;
    if (nonce.every((x) => x === 0)) throw new Error('all-zero nonce');
    let len;
    [len, o] = readCompactSize(b, o);
    if (o + len > b.length) throw new Error('truncated');
    return { paths, secrets, nonce, ciphertext: b.subarray(o, o + len) };   // trailing bytes ignored
}

/** Try each x-only key against each stored secret. → { items, key } or null. */
export function openBackup(b, xonlyKeys) {
    const p = parseBackup(b);
    for (const k of xonlyKeys) {
        const si = taggedHash('BIP138_INDIVIDUAL_SECRET', xonly(k));
        for (const c of p.secrets) {
            let plain;
            try { plain = decrypt(p.ciphertext, xor(c, si), p.nonce); } catch (_) { continue; }
            return { items: parsePayload(plain), key: xonly(k), paths: p.paths };
        }
    }
    return null;
}

// ---- which keys of a descriptor may open its backup ----
const HASH_FNS = new Set(['sha256', 'hash256', 'ripemd160', 'hash160', 'older', 'after', 'raw', 'addr']);

function parseDescriptor(str) {
    const s = str.replace(/#[0-9a-z]{8}$/, '').trim();
    let i = 0;
    const node = () => {
        let start = i;
        while (i < s.length && !'(),{}'.includes(s[i])) {
            if (s[i] === '[') { const j = s.indexOf(']', i); if (j < 0) throw new Error('unclosed ['); i = j + 1; } else i++;
        }
        const text = s.slice(start, i).trim();
        if (s[i] === '(') {
            i++;
            const args = list(')');
            let suffix = '';
            start = i;
            while (i < s.length && !'(),{}'.includes(s[i])) i++;
            suffix = s.slice(start, i);
            return { fn: text, args, suffix };
        }
        if (s[i] === '{' && !text) { i++; return { fn: '{}', args: list('}'), suffix: '' }; }
        return { leaf: text };
    };
    const list = (close) => {
        const out = [];
        if (s[i] === close) { i++; return out; }
        for (;;) {
            out.push(node());
            if (s[i] === ',') { i++; continue; }
            if (s[i] === close) { i++; return out; }
            throw new Error('bad descriptor');
        }
    };
    const root = node();
    if (i !== s.length) throw new Error('bad descriptor');
    return root;
}

function classifyKey(text) {
    const m = /^(\[[^\]]*\])?([^/]+)(\/.*)?$/.exec(text);
    if (!m) return null;
    const body = m[2], tail = m[3] || '';
    if (/^[0-9a-fA-F]+$/.test(body)) {
        if (body.length === 64) return { literal: true, x: body.toLowerCase() };
        if (body.length === 66 || body.length === 130) return { literal: true, x: body.slice(2, 66).toLowerCase() };
        return null;
    }
    if (/^[1-9A-HJ-NP-Za-km-z]{50,120}$/.test(body)) {
        let raw;
        try { raw = b58c.decode(body); } catch (_) { throw new Error('a key in the descriptor is not valid'); }
        if (raw.length !== 78) {
            throw new Error('the descriptor holds a private key: remove it before making a backup');
        }
        if (raw[45] === 0) throw new Error('the descriptor holds a private key (xprv): remove it before making a backup');
        return { xpub: true, x: hex(raw.subarray(46, 78)), derived: tail.length > 1 };
    }
    return null;
}

/**
 * descriptors: string[] → { keys: [32-byte Uint8Array] (sorted), keysHex, excluded: [{ key, why }] }.
 * Throws if a descriptor holds private key material.
 */
export function recipientKeys(descriptors) {
    const eligible = new Set(), exposed = new Set(), notes = [];
    const walk = (n, inMusig) => {
        if (n.leaf !== undefined) {
            if (!n.leaf || /^\d+$/.test(n.leaf)) return;
            const k = classifyKey(n.leaf);
            if (!k) return;
            if (k.literal) { exposed.add(k.x); notes.push({ key: n.leaf, why: 'a plain public key, seen on chain when spent' }); return; }
            if (k.derived || inMusig) eligible.add(k.x);
            else { exposed.add(k.x); notes.push({ key: n.leaf, why: 'an xpub with no derivation after it, seen on chain when spent' }); }
            return;
        }
        if (HASH_FNS.has(n.fn)) return;
        const m = inMusig || n.fn === 'musig';
        n.args.forEach((a) => walk(a, m));
    };
    for (const d of descriptors) walk(parseDescriptor(d), false);
    exposed.add(NUMS_X);
    const keysHex = [...eligible].filter((x) => {
        if (exposed.has(x)) { if (x !== NUMS_X) notes.push({ key: x, why: 'its xpub is also used without derivation' }); return false; }
        return true;
    }).sort();
    return { keys: keysHex.map(unhex), keysHex, excluded: notes };
}

/** Make a backup of one descriptor, with an optional name (a string item). */
export function backupDescriptor(descriptor, { name = '', paths = [], random } = {}) {
    const { keys, excluded } = recipientKeys([descriptor]);
    if (!keys.length) throw new Error('none of this wallet’s keys can open a backup of it');
    const items = [{ type: { bip: BIP380 }, content: enc.encode(descriptor) }];
    if (name) items.push({ type: { string: true }, content: enc.encode(name) });
    return { bytes: encodeBackup(keys, items, { paths, random }), keys, excluded };
}

/** Open a backup with candidate x-only keys → { descriptor, name, key } or null. */
export function openDescriptorBackup(bytes, xonlyKeys) {
    const r = openBackup(bytes, xonlyKeys);
    if (!r) return null;
    let descriptor = '', name = '';
    for (const it of r.items) {
        if (it.type === 1 && it.bip === BIP380 && !descriptor) descriptor = dec.decode(it.content);
        else if (it.type === 3 && !name) name = dec.decode(it.content);
    }
    return { descriptor, name, key: r.key, paths: r.paths.map(formatPath), items: r.items };
}

/** The common account paths the BIP lists, for mainnet (0) and test networks (1). */
export function commonPaths() {
    const out = [];
    for (const coin of [0, 1]) for (let a = 0; a <= 9; a++) {
        for (const p of [44, 49, 84, 86, 87]) out.push(`m/${p}'/${coin}'/${a}'`);
        out.push(`m/48'/${coin}'/${a}'/1'`, `m/48'/${coin}'/${a}'/2'`);
    }
    return out;
}

export const toBase64 = (b) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
export const fromBase64 = (t) => Uint8Array.from(atob(t.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
