/**
 * test-bip138-vectors.mjs — shared/bip138.js against every official BIP-138
 * test vector (test-fixtures/bip138/, draft v0.1.3), plus round trips.
 * Run:  node test-bip138-vectors.mjs
 */
import { readFileSync } from 'node:fs';
import * as B from './shared/bip138.js';

let pass = 0, fail = 0;
const ck = (name, cond, extra) => { (cond ? pass++ : fail++); if (!cond) console.log(`  [FAIL] ${name}${extra ? '  → ' + extra : ''}`); };
const V = (f) => JSON.parse(readFileSync(new URL('./test-fixtures/bip138/' + f, import.meta.url), 'utf8'));
const { hex, unhex } = B;
const throws = (f) => { try { f(); return false; } catch (_) { return true; } };
const section = (name, f) => { const p0 = pass, f0 = fail; f(); console.log(`${name}: ${pass - p0} passed, ${fail - f0} failed`); };

section('recipient_keys', () => {
    for (const v of V('recipient_keys.json')) {
        let got;
        try { got = B.recipientKeys(v.descriptors).keysHex; } catch (e) { got = 'threw ' + e.message; }
        if (v.expected_keys === null) ck(v.description, Array.isArray(got) && got.length === 0, JSON.stringify(got));
        else ck(v.description, JSON.stringify(got) === JSON.stringify(v.expected_keys), JSON.stringify(got) + ' vs ' + JSON.stringify(v.expected_keys));
    }
});

section('content_type', () => {
    for (const v of V('content_type.json')) {
        const b = unhex(v.content);
        let ok;
        try { const [t, o] = B.parseContentType(b, 0); ok = t.type !== 0 && o === b.length; } catch (_) { ok = false; }
        ck(v.description, ok === v.valid, 'got ' + ok);
    }
});

section('payload', () => {
    for (const v of V('payload.json')) {
        let items = null;
        try { items = B.parsePayload(unhex(v.payload)); } catch (_) {}
        if (!v.valid) ck(v.description, items === null);
        else ck(v.description, items && JSON.stringify(items.map((i) => ({ type: i.type, content: hex(i.content) }))) === JSON.stringify(v.items), JSON.stringify(items));
    }
});

section('derivation_path', () => {
    for (const v of V('derivation_path.json')) {
        let got = null;
        try { got = hex(B.encodeDerivationPaths(v.paths)); } catch (_) {}
        if (v.expected === null || v.expected === undefined) ck(v.description, got === null, got);
        else ck(v.description, got === v.expected, got + ' vs ' + v.expected);
    }
});

section('individual_secrets', () => {
    for (const v of V('individual_secrets.json')) {
        let got = null;
        try { got = hex(B.encodeIndividualSecrets(v.secrets)); } catch (_) {}
        if (v.expected === null || v.expected === undefined) ck(v.description, got === null, got);
        else ck(v.description, got === v.expected, (got || '').slice(0, 40));
    }
});

section('encryption_secret', () => {
    for (const v of V('encryption_secret.json')) {
        const keys = v.keys.map((k) => B.xonly(unhex(k)));
        const r = B.secretsFor(keys);
        ck(v.description + ' (secret)', hex(r.secret) === v.decryption_secret, hex(r.secret));
        // individual_secrets are listed in the keys' sorted (x-only) order, duplicates once
        const got = r.individual.map(hex);
        ck(v.description + ' (individual)', JSON.stringify(got) === JSON.stringify(v.individual_secrets), JSON.stringify(got));
    }
});

section('chacha20poly1305_encryption', () => {
    for (const v of V('chacha20poly1305_encryption.json')) {
        let got = null;
        try { got = hex(B.encrypt(unhex(v.plaintext), unhex(v.secret), unhex(v.nonce))); } catch (_) {}
        ck(v.description, got === v.ciphertext, got);
        if (v.ciphertext) ck(v.description + ' (decrypts)', hex(B.decrypt(unhex(v.ciphertext), unhex(v.secret), unhex(v.nonce))) === v.plaintext);
    }
});

section('encrypted_backup', () => {
    for (const v of V('encrypted_backup.json')) {
        const keys = v.keys.map((k) => B.xonly(unhex(k)));
        const ct = unhex(v.content);
        const [type] = B.parseContentType(ct, 0);
        const asType = type.type === 1 ? { bip: type.bip } : type.type === 2 ? { vendor: type.params } : { string: true };
        const plain = (p) => new TextEncoder().encode(p);   // the vectors' plaintexts are text
        const items = [{ type: asType, content: plain(v.plaintext) }];
        for (const x of v.extra || []) {
            const [t] = B.parseContentType(unhex(x.content), 0);
            items.push({ type: t.type === 1 ? { bip: t.bip } : { string: true }, content: plain(x.plaintext) });
        }
        let got = null;
        try { got = hex(B.encodeBackup(keys, items, { paths: v.derivation_paths, decoys: v.decoy_individual_secrets, nonce: unhex(v.nonce) })); } catch (_) {}
        if (v.valid === false) {
            ck(v.description + ' (refused to make)', got === null);
            ck(v.description + ' (refused to open)', throws(() => B.parseBackup(unhex(v.expected))));
            continue;
        }
        ck(v.description + ' (bytes)', got === v.expected, (got || 'null').slice(0, 60) + ' vs ' + v.expected.slice(0, 60));
        ck(v.description + ' (base64)', B.toBase64(unhex(v.expected)) === v.expected_base64);
        const withTrailing = unhex(v.expected + (v.trailing || ''));
        for (const k of keys) {
            const r = B.openBackup(withTrailing, [k]);
            ck(v.description + ' (opens with key ' + hex(k).slice(0, 8) + ')', r && hex(r.items[0].content) === hex(items[0].content));
        }
    }
});

section('bip380_descriptor_backup', () => {
    for (const v of V('bip380_descriptor_backup.json')) {
        const doc = JSON.stringify(v.document);
        const keys = B.recipientKeys(v.document.descriptor_sets.flatMap((s) => [s.descriptor, s.change_descriptor].filter(Boolean))).keys;
        const bytes = B.encodeBackup(keys, [{ type: { bip: 380 }, content: new TextEncoder().encode(doc) }]);
        const r = B.openBackup(bytes, keys);
        ck(v.description + ' (round trip)', r && new TextDecoder().decode(r.items[0].content) === doc);
    }
});

section('SafeKeep round trips', () => {
    const d = "wsh(sortedmulti(2,[58b7f8dc/48'/1'/0'/2']tpubDEPBvXvhta3pjVaKokqC3eeMQnszj9ehFaA2zD5nSdkaccwGAizu8jVB2NeSpvmP2P52MBoZvNCixqXRJnTyXx51FQzARR63tjxQSyP3Btw/<0;1>/*,[d34db33f/48'/1'/0'/2']tpubDC5FSnBiZDMmhiuCmWAYsLwgLYrrT9rAqvTySfuCCrgsWz8wxMXUS9Tb9iVMvcRbvFcAHGkMD5Kx8koh4GquNGNTfohfk7pgjhaPCdXpoba/<0;1>/*))";
    const { bytes, keys } = B.backupDescriptor(d, { name: 'Family 2-of-2' });
    ck('two keys can open it', keys.length === 2);
    const p = B.parseBackup(bytes);
    ck('decoys bring the secrets to 5', p.secrets.length === 5);
    ck('nothing in the clear: no xpub, fingerprint or name', !new TextDecoder('latin1').decode(bytes).includes('tpub') && !hex(bytes).includes('58b7f8dc') && !new TextDecoder('latin1').decode(bytes).includes('Family'));
    for (const k of keys) { const r = B.openDescriptorBackup(bytes, [k]); ck('opens with each key, descriptor and name back', r && r.descriptor === d && r.name === 'Family 2-of-2'); }
    ck('a key that isn\'t one of them opens nothing', B.openDescriptorBackup(bytes, [new Uint8Array(32).fill(7)]) === null);
    const cut = bytes.slice(0, bytes.length - 5);
    ck('a truncated backup is refused', throws(() => B.openDescriptorBackup(cut, keys)));
    const flip = bytes.slice(); flip[flip.length - 3] ^= 1;
    ck('a changed byte: the authentication fails, nothing opens', B.openDescriptorBackup(flip, keys) === null);
    ck('a descriptor with an xprv is refused', throws(() => B.recipientKeys(["wpkh(tprv8ZgxMBicQKsPd7Uf69XL1XwhmjHopUGep8GuEiJDZmbQz6o58LninorQAfcKZWARbtRtfnLcJ5MQ2AtHcQJCCRUcMRvmDUjyEmNUWwx8UbK/0/*)"])));
    ck('the common account paths: 140 (both networks, accounts 0-9)', B.commonPaths().length === 140);
});

console.log(`\ntest-bip138-vectors: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
