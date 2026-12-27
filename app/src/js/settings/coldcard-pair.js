// ===========================================================================
// SETTINGS → COLDCARD — pair / forget
// ===========================================================================
let _ccPendingDetect = null;

function _ccSettingsShowStatus(text, isError) {
    const el = document.getElementById('settings-coldcard-status');
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? 'var(--skb-danger)' : 'var(--skb-text)';
}

async function ccSettingsRefresh() {
    const os = window.SafeKeepOS;
    const pairBtn = document.getElementById('settings-coldcard-pair-btn');
    const forgetBtn = document.getElementById('settings-coldcard-forget-btn');
    const confirmEl = document.getElementById('settings-coldcard-confirm');
    if (!pairBtn) return;
    if (confirmEl) { confirmEl.style.display = 'none'; confirmEl.textContent = ''; }
    _ccPendingDetect = null;
    // Send a passphrase: not in the demo file (no USB), nor without the bridge.
    const ccppBlock = document.getElementById('ccpp-block');
    if (ccppBlock) ccppBlock.hidden = _skvDemoActive() || !(os && typeof os.coldcardSendPassphrase === 'function');
    const ccsdBlock = document.getElementById('ccsd-block');
    if (ccsdBlock) ccsdBlock.hidden = _skvDemoActive() || !(os && typeof os.coldcardSendSeed === 'function');
    if (!os || typeof os.coldcardGetPairing !== 'function') {
        _ccSettingsShowStatus('Coldcard support is not available in this build.', true);
        pairBtn.style.display = 'none'; forgetBtn.style.display = 'none';
        return;
    }
    const p = await os.coldcardGetPairing();
    if (p) {
        _ccSettingsShowStatus('Paired: fingerprint ' + p.xfp + (p.serial ? '  ·  serial ' + p.serial : '') +
            (p.temporary ? '  ·  this temporary session only' : ''), false);
        pairBtn.textContent = 'Pair a different Coldcard';
        forgetBtn.style.display = '';
    } else {
        _ccSettingsShowStatus('Not paired.', false);
        pairBtn.textContent = 'Pair Coldcard';
        forgetBtn.style.display = 'none';
    }
    pairBtn.style.display = '';
    pairBtn.disabled = false; forgetBtn.disabled = false;
}

async function ccSettingsStartPair() {
    const os = window.SafeKeepOS;
    const pairBtn = document.getElementById('settings-coldcard-pair-btn');
    const confirmEl = document.getElementById('settings-coldcard-confirm');
    if (!os || !pairBtn || !confirmEl) return;
    pairBtn.disabled = true;
    confirmEl.style.display = 'none'; confirmEl.textContent = '';
    _ccSettingsShowStatus('Looking for a Coldcard… (plugged in, unlocked with its PIN, and USB turned on)', false);
    const d = await os.coldcardDetect();
    pairBtn.disabled = false;
    if (!d || !d.ok) { _ccSettingsShowStatus((d && d.error) || 'No Coldcard found.', true); return; }
    _ccPendingDetect = d;
    pairBtn.style.display = 'none';
    const forgetBtn = document.getElementById('settings-coldcard-forget-btn');
    if (forgetBtn) forgetBtn.style.display = 'none';
    _ccSettingsShowStatus('Found a Coldcard.', false);
    confirmEl.style.display = '';
    confirmEl.appendChild(_psbtEl('div', { class: 'psbt-alert info', style: 'margin-bottom: 0.5rem;' },
        'Fingerprint ' + d.xfp + (d.serial ? '  ·  serial ' + d.serial : '') +
        '. Check this matches the Coldcard\'s fingerprint in your wallet software (in Sparrow: the wallet\'s Settings → the Coldcard keystore → Master fingerprint) before pairing.'));
    const row = _psbtEl('div', { style: 'display: flex; gap: 0.5rem; flex-wrap: wrap;' });
    row.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn skb-btn--primary', onclick: ccSettingsConfirmPair },
        'It matches — pair ' + d.xfp));
    row.appendChild(_psbtEl('button', { type: 'button', class: 'skb-btn', onclick: ccSettingsRefresh }, 'Cancel'));
    confirmEl.appendChild(row);
}

async function ccSettingsConfirmPair() {
    const os = window.SafeKeepOS;
    const d = _ccPendingDetect;
    if (!os || !d) return;
    const confirmEl = document.getElementById('settings-coldcard-confirm');
    if (confirmEl) confirmEl.querySelectorAll('button').forEach(b => { b.disabled = true; });
    _ccSettingsShowStatus('Pairing…', false);
    const r = await os.coldcardPair(d.xfp, d.master_xpub);
    if (r && r.ok) {
        await ccSettingsRefresh();
    } else {
        await ccSettingsRefresh();
        _ccSettingsShowStatus((r && r.error) || 'Pairing failed.', true);
    }
}

async function ccSettingsForget() {
    const os = window.SafeKeepOS;
    if (!os) return;
    const forgetBtn = document.getElementById('settings-coldcard-forget-btn');
    if (forgetBtn) forgetBtn.disabled = true;
    const r = await os.coldcardUnpair();
    await ccSettingsRefresh();
    if (!r || !r.ok) _ccSettingsShowStatus((r && r.error) || 'Could not forget the Coldcard.', true);
}

