// ---- Trezor passphrase (the Trezor's passphrase wallet signs) ----
// The Trezor One takes its passphrase from the computer. Typed twice, or
// from the Passphrase Library, or the one applied on the Dashboard. The
// helper checks the pairing on the standard wallet first, then that the
// passphrase wallet is one of this transaction's keys. Kept only until the
// Trezor has signed or a new transaction is loaded.
let _psbtTzPp = { on: false, value: '', confirm: '', trusted: '', show: false, note: '' };

function _psbtTzPpReset() { _psbtTzPp = { on: false, value: '', confirm: '', trusted: '', show: false, note: '' }; }

/* The passphrase to send to the Trezor, '' for none, or null if not ready (unconfirmed). */
function _psbtTzPpValue() {
    const p = _psbtTzPp;
    if (!p.on) return '';
    if (!p.value) return null;
    if (p.trusted === p.value || p.confirm === p.value) return p.value;
    return null;
}

function _psbtTzPpProblem() {
    const p = _psbtTzPp;
    if (!p.on) return '';
    if (!p.value) return 'Type the Trezor’s passphrase, or choose one from the Passphrase Library.';
    if (/[\x00-\x1f\x7f]/.test(p.value)) return 'A Trezor can’t take tabs or new lines in a passphrase.';
    if (new TextEncoder().encode(p.value.normalize('NFKD')).length > 50) return 'A Trezor One takes a passphrase of at most 50 bytes.';
    if (p.trusted !== p.value && p.confirm !== p.value) return p.confirm ? 'The two entries don’t match yet. Capitals and spaces count.' : 'Type the passphrase again in the second box.';
    return '';
}

/* The passphrase box, shown under the Trezor button. */
async function _psbtTzPpRender(card, offerLabel) {
    const p = _psbtTzPp, os = window.SafeKeepOS;
    // The passphrase applied on the Dashboard (same seed as the Trezor) fills it in once.
    if (!p.on && !p.value && !p.note) {
        let applied = '';
        try { applied = (os && typeof os.getPassphrase === 'function') ? (os.getPassphrase() || '') : ''; } catch (_) {}
        if (applied) { p.value = applied; p.trusted = applied; p.note = 'Filled in with the passphrase applied on the Dashboard.'; }
    }
    const box = _psbtEl('div', { class: 'psbt-tz-pp', id: 'psbt-tz-pp', style: 'margin-top: 0.75rem; padding: 0.65rem 0.8rem; border: 1px solid var(--skb-border); font-size: 0.8125rem;' });
    const cb = _psbtEl('input', { type: 'checkbox', id: 'psbt-tz-pp-on' });
    cb.checked = p.on;
    cb.onchange = function () { _psbtTzPp.on = cb.checked; _psbtUpdateCosignCard(); };
    const lab = _psbtEl('label', { for: 'psbt-tz-pp-on', style: 'display: flex; gap: 0.45rem; align-items: center; cursor: pointer;' });
    lab.appendChild(cb);
    lab.appendChild(document.createTextNode(offerLabel || 'Use a passphrase on the Trezor (its passphrase wallet signs)'));
    box.appendChild(lab);
    if (p.on) {
        const mk = (id, val, ph, onIn) => {
            const i = _psbtEl('input', { type: p.show ? 'text' : 'password', id: id, autocomplete: 'off', spellcheck: 'false', placeholder: ph,
                style: 'flex: 1; padding: 0.4rem 0.55rem; background: var(--skb-bg-input); border: 1px solid var(--skb-border); color: var(--skb-text); font-family: var(--skb-mono); font-size: 0.8125rem;' });
            i.value = val; i.oninput = function () { onIn(i.value); };
            return i;
        };
        const row1 = _psbtEl('div', { style: 'display: flex; gap: 0.4rem; margin-top: 0.5rem;' });
        row1.appendChild(mk('psbt-tz-pp-input', p.value, 'The Trezor’s passphrase', function (v) { _psbtTzPp.value = v; if (_psbtTzPp.trusted !== v) _psbtTzPp.note = ''; _psbtTzPpRefreshNote(); }));
        const eye = _psbtEl('button', { type: 'button', class: 'skb-btn', id: 'psbt-tz-pp-eye', style: 'font-size: 0.75rem;' }, p.show ? 'Hide' : 'Show');
        eye.onclick = function () { _psbtTzPp.show = !_psbtTzPp.show; _psbtUpdateCosignCard(); };
        row1.appendChild(eye);
        box.appendChild(row1);
        if (p.trusted !== p.value || !p.value) {
            const row2 = _psbtEl('div', { style: 'display: flex; gap: 0.4rem; margin-top: 0.4rem;' });
            row2.appendChild(mk('psbt-tz-pp-confirm', p.confirm, 'Type it again', function (v) { _psbtTzPp.confirm = v; _psbtTzPpRefreshNote(); }));
            box.appendChild(row2);
        }
        // From the Passphrase Library (read only).
        let list = [];
        try { list = (os && typeof os.listPassphrases === 'function') ? await os.listPassphrases() : []; } catch (_) {}
        if (list.length) {
            const sel = _psbtEl('select', { id: 'psbt-tz-pp-lib', style: 'margin-top: 0.4rem; width: 100%; padding: 0.35rem 0.5rem; background: var(--skb-bg-input); border: 1px solid var(--skb-border); color: var(--skb-text); font-size: 0.8125rem;' });
            sel.appendChild(_psbtEl('option', { value: '' }, 'Or choose from the Passphrase Library…'));
            list.forEach(e => sel.appendChild(_psbtEl('option', { value: e.slug }, e.nickname)));
            sel.onchange = async function () {
                if (!sel.value) return;
                let r = null;
                try { r = await os.loadPassphrase(sel.value); } catch (_) {}
                if (r && r.found) { _psbtTzPp.value = r.passphrase || ''; _psbtTzPp.trusted = _psbtTzPp.value; _psbtTzPp.confirm = ''; _psbtTzPp.note = 'From the Passphrase Library: ' + (r.nickname || '') + '.'; }
                _psbtUpdateCosignCard();
            };
            box.appendChild(sel);
        }
        box.appendChild(_psbtEl('div', { id: 'psbt-tz-pp-note', style: 'margin-top: 0.4rem; line-height: 1.5;' }));
        box.appendChild(_psbtEl('div', { style: 'margin-top: 0.3rem; color: var(--skb-text-dim); line-height: 1.5;' },
            'SafeKeep checks the Trezor first by its standard wallet, then opens the passphrase wallet and signs only if it is one of this transaction’s keys. Passphrase protection must be on in the Trezor’s settings.'));
    }
    card.appendChild(box);
    _psbtTzPpRefreshNote();
}

function _psbtTzPpRefreshNote() {
    const el = document.getElementById('psbt-tz-pp-note');
    if (!el) return;
    const problem = _psbtTzPpProblem();
    el.textContent = problem || _psbtTzPp.note || '';
    el.style.color = problem ? 'var(--skb-warning, #f59e0b)' : 'var(--skb-text-muted)';
}

async function _psbtUpdateCosignCard() {
    const card = document.getElementById('psbt-cosign-card');
    if (!card) return;
    // After every signature added here (SafeKeep's, a Seed Vault seed, a
    // Coldcard, a Trezor): check them all again (NONCE_CHECK_DESIGN.md).
    _psbtShowSigCheck('export', _psbtSignedBytes).catch(() => {});
    _psbtRememberPending();
    const st = _psbtSigningStatus(_psbtSignedBytes);
    if (!st || st.complete) psbtReplyClose();
    if (!st) {
        if (_psbtHwMode) {
            card.textContent = '';
            card.style.display = '';
            card.appendChild(_psbtEl('div', { class: 'psbt-card-title' }, 'Hardware signing'));
            card.appendChild(_psbtEl('div', { class: 'psbt-alert warning' },
                'SafeKeep can’t tell which key signs this transaction: its inputs don’t name their keys the usual way (or mix kinds of inputs). ' +
                'Sign it in your wallet software with the hardware wallet instead.'));
            return;
        }
        card.style.display = 'none'; card.textContent = ''; return;
    }
    // A single-signature spend SafeKeep signed itself needs no card (as before);
    // it shows when a hardware wallet must sign, or has just signed.
    if (st.single && st.complete && !_psbtHwMode && !(_psbtCosignMessage && _psbtCosignMessage.kind === 'success')) {
        card.style.display = 'none'; card.textContent = ''; return;
    }

    const os = window.SafeKeepOS;
    let pairing = null, tzPairing = null;
    try { pairing = (os && typeof os.coldcardGetPairing === 'function') ? await os.coldcardGetPairing() : null; } catch (_) {}
    try { tzPairing = (os && typeof os.trezorGetPairing === 'function') ? await os.trezorGetPairing() : null; } catch (_) {}
    const vaultFp = _psbtVaultFingerprint();
    // Seed Vault seeds that are keys of this transaction (by fingerprint,
    // without a passphrase), so they can sign without leaving this screen.
    const svByFp = {};
    const svUnavailable = !(os && typeof os.seedVaultAvailable === 'function' && os.seedVaultAvailable());
    try {
        if (os && typeof os.seedVaultAvailable === 'function' && os.seedVaultAvailable() && typeof os.loadSeedVault === 'function') {
            (await os.loadSeedVault() || []).forEach(function (e) { if (e && e.fingerprint) svByFp[e.fingerprint.toUpperCase()] = e.name; });
        }
    } catch (_) {}

    card.textContent = '';
    card.style.display = '';
    card.appendChild(_psbtEl('div', { class: 'psbt-card-title' }, st.single
        ? (st.complete ? 'Signed (single signature)' : 'Signature: not yet signed (single signature)')
        : 'Signatures: ' + Math.min(st.signed, st.required) + ' of ' + st.required));

    const list = _psbtEl('div', { style: 'display: flex; flex-direction: column; gap: 0.3rem; font-family: var(--skb-mono); font-size: 0.8125rem; margin-bottom: 0.75rem;' });
    st.cosigners.forEach(c => {
        let label = c.fp;
        const tags = [];
        if (pairing && c.fp === pairing.xfp) tags.push('Coldcard (paired)');
        if (tzPairing && c.fp === tzPairing.xfp) tags.push('Trezor (paired)');
        if (vaultFp && c.fp === vaultFp) tags.push('SafeKeep vault');
        else if (svByFp[c.fp]) tags.push('Seed Vault: ' + svByFp[c.fp]);
        if (tags.length) label += '  · ' + tags.join(' · ');
        list.appendChild(_psbtEl('div', { style: 'color: ' + (c.signed ? 'var(--skb-secondary, #3fb950)' : 'var(--skb-text-muted)') + ';' },
            (c.signed ? '✓ ' : '○ ') + label));
    });
    card.appendChild(list);

    if (_psbtCosignMessage) {
        card.appendChild(_psbtEl('div', { class: 'psbt-alert ' + _psbtCosignMessage.kind }, _psbtCosignMessage.text));
    }

    if (st.complete) {
        if (!_psbtCosignMessage || _psbtCosignMessage.kind !== 'success') {
            card.appendChild(_psbtEl('div', { class: 'psbt-alert success' },
                'All required signatures are present. ' + (_psbtFlash && _psbtFlash.present ? 'Save it to the flash drive, or scan the QR code below with your wallet' : 'Scan the QR code below with Sparrow (or your coordinator)') + ' — it will check the signatures and broadcast.'));
        }
        return;
    }

    // How many more are needed is said once, in the status above this card.

    if (_psbtCosignConfirm) {
        const box = _psbtEl('div', { class: 'psbt-alert info', style: 'margin-bottom: 0.6rem;' });
        box.appendChild(_psbtEl('div', { style: 'margin-bottom: 0.5rem;' }, _psbtCosignConfirm.text));
        const row = _psbtEl('div', { style: 'display: flex; gap: 0.5rem; flex-wrap: wrap;' });
        const cf = _psbtCosignConfirm;
        row.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn skb-btn--primary', id: 'psbt-cosign-confirm-yes',
            onclick: function () { _psbtCosignConfirm = null; cf.resolve(true); } }, cf.yesLabel));
        row.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn', id: 'psbt-cosign-confirm-no',
            onclick: function () { _psbtCosignConfirm = null; cf.resolve(false); } }, 'Cancel'));
        box.appendChild(row);
        card.appendChild(box);
    }

    const actions = _psbtEl('div', { class: 'psbt-actions', style: 'margin-top: 0;' });
    if (_psbtHwMode) {
        // Hardware-only: offer both device types; the device is identified
        // and confirmed against this transaction's keys when clicked.
        const tzOk = _psbtHasPrevTxs(_psbtSignedBytes);
        actions.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn skb-btn--primary', id: 'psbt-cosign-trezor-btn',
            onclick: psbtCosignTrezor }, _psbtCosignBusy === 'trezor' ? 'Waiting for Trezor…' : 'Sign with Trezor'));
        actions.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn skb-btn--primary', id: 'psbt-cosign-coldcard-btn',
            onclick: psbtCosignColdcard }, _psbtCosignBusy === 'coldcard' ? 'Waiting for Coldcard…' : 'Sign with Coldcard'));
        if (!st.single && _psbtPending) actions.appendChild(_psbtReplyButton());
        card.appendChild(actions);
        if (_psbtCosignBusy) actions.querySelectorAll('button').forEach(b => { b.disabled = true; });
        if (!tzOk) {
            const tb = document.getElementById('psbt-cosign-trezor-btn');
            if (tb) { tb.disabled = true; tb.style.opacity = '0.45'; tb.style.cursor = 'not-allowed'; }
            card.appendChild(_psbtEl('div', { class: 'psbt-alert warning', style: 'margin-top: 0.6rem;', id: 'psbt-trezor-prevtx-note' }, _PSBT_TREZOR_PREVTX_NOTE));
        }
        if (tzOk) await _psbtTzPpRender(card);
        card.appendChild(_psbtEl('p', { style: 'font-size: 0.8125rem; color: var(--skb-text-dim); margin: 0.5rem 0 0;' },
            'Plug in one device at a time. After it signs, unplug it and plug in the next one.'));
        return;
    }
    const ccCosigner = pairing ? st.cosigners.find(c => c.fp === pairing.xfp) : null;
    if (ccCosigner && !ccCosigner.signed) {
        actions.appendChild(_psbtEl('button', {
            type: 'button', class: 'skb-btn skb-btn--primary', id: 'psbt-cosign-coldcard-btn',
            onclick: psbtCosignColdcard
        }, _psbtCosignBusy === 'coldcard' ? 'Waiting for Coldcard…' : 'Sign with Coldcard (' + pairing.xfp + ')'));
    }
    const tzCosigner = tzPairing ? st.cosigners.find(c => c.fp === tzPairing.xfp) : null;
    // Unsigned keys SafeKeep can't name: one may be the paired Trezor's passphrase wallet.
    const unknownUnsigned = st.cosigners.filter(c => !c.signed && !(pairing && c.fp === pairing.xfp) && !(tzPairing && c.fp === tzPairing.xfp) && !(vaultFp && c.fp === vaultFp));
    const tzPpOffer = !!(tzPairing && !(tzCosigner && !tzCosigner.signed) && unknownUnsigned.length);
    const tzShow = !!((tzCosigner && !tzCosigner.signed) || (tzPpOffer && _psbtTzPp.on));
    const tzBlocked = !!(tzShow && !_psbtHasPrevTxs(_psbtSignedBytes));
    if (tzShow) {
        actions.appendChild(_psbtEl('button', {
            type: 'button', class: 'skb-btn skb-btn--primary', id: 'psbt-cosign-trezor-btn',
            onclick: psbtCosignTrezor
        }, _psbtCosignBusy === 'trezor' ? 'Waiting for Trezor…'
            : (_psbtTzPp.on ? 'Sign with Trezor (passphrase wallet)' : 'Sign with Trezor (' + tzPairing.xfp + ')')));
    }
    // Seed Vault seeds that aren't this wallet's unsigned keys: say so,
    // with fingerprints, so a mismatch (often a passphrase) can be seen.
    {
        const svFps = Object.keys(svByFp);
        const unsigned = st.cosigners.filter(function (c) { return !c.signed; });
        const matched = unsigned.some(function (c) { return svByFp[c.fp] && !(vaultFp && c.fp === vaultFp); });
        if (!st.complete && unsigned.length && !matched) {
            let why = '';
            if (svFps.length) {
                why = 'None of your Seed Vault seeds (' + svFps.map(function (f) { return svByFp[f] + ' ' + f; }).join(', ') +
                    ') is a key of this transaction that still has to sign (' + unsigned.map(function (c) { return c.fp; }).join(', ') + '). ' +
                    'A seed used with a passphrase has a different fingerprint from its words alone.';
            } else if (svUnavailable) {
                why = 'The Seed Vault isn\u2019t available in this session, so its seeds can\u2019t sign here.';
            } else {
                why = 'No seed in your Seed Vault is one of this wallet\u2019s keys: it\u2019s empty. To sign here with another cosigner\u2019s seed, ' +
                    'add it in the Seed Vault (Dashboard \u2192 Seed Vault).';
            }
            if (why) card.appendChild(_psbtEl('p', { class: 'psbt-quiet-note', id: 'psbt-cosign-sv-note' }, why));
        }
    }
    // One button per Seed Vault seed that still has to sign (never the seed in use).
    st.cosigners.forEach(function (c) {
        if (c.signed || !svByFp[c.fp] || (vaultFp && c.fp === vaultFp)) return;
        actions.appendChild(_psbtEl('button', {
            type: 'button', class: 'skb-btn skb-btn--primary psbt-cosign-sv-btn', 'data-fp': c.fp,
            onclick: function () { psbtCosignSeedVault(c.fp); }
        }, _psbtCosignBusy === 'seedvault:' + c.fp ? 'Signing\u2026' : 'Sign with ' + svByFp[c.fp] + ' (' + c.fp + ')'));
    });
    if (!st.single && _psbtPending) actions.appendChild(_psbtReplyButton());
    actions.appendChild(_psbtEl('button', {
        type: 'button', class: 'skb-btn', id: 'psbt-cosign-seed-btn', onclick: psbtCosignAnotherSeed
    }, 'Sign with another seed'));
    card.appendChild(actions);
    // As the Output Descriptor builder warns: if this vault alone holds enough
    // of the wallet's keys to spend, the wallet is only as safe as this drive.
    const heldHere = st.cosigners.filter(function (c) { return (vaultFp && c.fp === vaultFp) || svByFp[c.fp]; }).length;
    if (!st.single && heldHere >= st.required && Object.keys(svByFp).length) {
        card.appendChild(_psbtEl('div', { class: 'psbt-alert warning', id: 'psbt-cosign-custody', style: 'margin-top: 0.6rem;' },
            'This SafeKeep vault holds ' + heldHere + ' of this wallet\u2019s ' + st.cosigners.length + ' keys, and ' + st.required +
            ' are enough to spend. That\u2019s convenient, but the wallet is then only as safe as this flash drive: keep enough keys only somewhere else (another device, or a Coldcard) that this drive alone can\u2019t spend.'));
    }
    if (_psbtCosignBusy) actions.querySelectorAll('button').forEach(b => { b.disabled = true; });
    if (tzBlocked) {
        const tb = document.getElementById('psbt-cosign-trezor-btn');
        if (tb) { tb.disabled = true; tb.style.opacity = '0.45'; tb.style.cursor = 'not-allowed'; }
        card.appendChild(_psbtEl('div', { class: 'psbt-alert warning', style: 'margin-top: 0.6rem;', id: 'psbt-trezor-prevtx-note' }, _PSBT_TREZOR_PREVTX_NOTE));
    } else if (tzShow || tzPpOffer) {
        await _psbtTzPpRender(card, tzPpOffer && !(tzCosigner && !tzCosigner.signed)
            ? 'Sign with the paired Trezor’s passphrase wallet (it may be one of the keys above)' : null);
    }

    const hints = [];
    if (pairing && !ccCosigner) {
        hints.push('Your paired Coldcard (' + pairing.xfp + ') is not one of this wallet\'s keys.');
    }
    if (tzPairing && !tzCosigner && !tzPpOffer) {
        hints.push('Your paired Trezor (' + tzPairing.xfp + ') is not one of this wallet\'s keys.');
    }
    if (!pairing && !tzPairing && os && typeof os.isBootDrive === 'function' && os.isBootDrive()) {
        hints.push('To co-sign with a Coldcard or Trezor over USB, pair it first in Device Options.');
    }
    hints.forEach(h => card.appendChild(_psbtEl('p', { style: 'font-size: 0.8125rem; color: var(--skb-text-dim); margin: 0.5rem 0 0;' }, h)));
}

