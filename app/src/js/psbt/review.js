// ---- Small HTML escape helper — used for any string going into innerHTML ----
function _psbtEscape(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Format a checksum preview for an address: first 6 chars + middle + last 6 chars.
 * Purely visual — helps the user spot-check without re-reading the whole string.
 */
function _psbtAddressChecksum(addr) {
    if (!addr) return '';
    var s = String(addr);
    if (s.length <= 12) return s;
    return s.slice(0, 6) + ' \u2026 ' + s.slice(-6);
}

/**
 * What the transaction spends and when it can be mined, for the review screen.
 * Pure: reads the parsed PSBT and the audit result, changes neither.
 * Returns {
 *   inputs: [{ index, amount (BigInt|null), address, wallet, path,
 *              sigs: { have, need, multisig } | null, finalized,
 *              relLock: { blocks } | { seconds } | null }],
 *   totalIn (BigInt|null), sending, changeBack, changeUnverified (BigInt),
 *   fee (BigInt|null), leaving (BigInt|null), destinations (count),
 *   lockTime: { kind: 'none'|'height'|'time', value, ignored },
 *   rbf (bool)
 * }
 */
function _psbtTxSummary(tx, audit) {
    const btcLib = window.BtcMath.btcSigner;
    const savedIn = (audit.savedWallets && audit.savedWallets.inputs) || [];
    const count = (x) => !x ? 0 : (x instanceof Map ? x.size : (Array.isArray(x) ? x.length : Object.keys(x).length));
    const inputs = (tx.inputs || []).map((inp, i) => {
        const prev = _psbtPrevOut(inp);
        const amount = prev ? prev.amount : null, script = prev ? prev.script : null;
        let address = '';
        try { if (script) address = btcLib.Address(PSBT_NETWORK).encode(btcLib.OutScript.decode(script)); } catch (e) { address = ''; }

        // Signatures: a multisig input needs m of its keys; anything else needs one.
        const finalized = !!((inp.finalScriptWitness && inp.finalScriptWitness.length) || (inp.finalScriptSig && inp.finalScriptSig.length));
        let sigs = null;
        let ms = null;
        for (const s of [inp.witnessScript, inp.redeemScript]) {
            if (!s || ms) continue;
            try { const d = btcLib.OutScript.decode(s); if (d.type === 'ms') ms = d; } catch (e) {}
        }
        if (finalized) sigs = null;
        else if (ms) sigs = { have: Math.min(count(inp.partialSig), ms.m), need: ms.m, multisig: ms.m + '-of-' + ms.pubkeys.length };
        else sigs = { have: (count(inp.partialSig) || inp.tapKeySig) ? 1 : 0, need: 1, multisig: '' };

        // BIP-68 relative lock: version 2+, sequence bit 31 clear.
        let relLock = null;
        const seq = inp.sequence === undefined ? 0xffffffff : (inp.sequence >>> 0);
        if ((tx.version >>> 0) >= 2 && !(seq & 0x80000000) && (seq & 0xffff)) {
            relLock = (seq & 0x00400000) ? { seconds: (seq & 0xffff) * 512 } : { blocks: seq & 0xffff };
        }
        const saved = savedIn.find(x => x.index === i);
        return {
            index: i, amount, address,
            wallet: saved && saved.wallet ? saved.wallet : null,
            path: saved && saved.wallet ? saved.chain + '/' + saved.child : '',
            sigs, finalized, relLock, sequence: seq
        };
    });

    let sending = 0n, changeBack = 0n, changeUnverified = 0n, destinations = 0;
    audit.outputs.forEach(o => {
        const amt = BigInt(o.amount);
        if (o.category === 'verified-change') changeBack += amt;
        else if (o.category === 'unverified-change') changeUnverified += amt;
        else { sending += amt; destinations++; }   // destinations and hijacked outputs both leave
    });
    const totalIn = inputs.every(x => x.amount !== null) ? inputs.reduce((s, x) => s + x.amount, 0n) : null;
    const fee = (audit.fee === null || audit.fee === undefined) ? null : BigInt(audit.fee);

    // nLockTime only applies if at least one input isn't final (sequence 0xffffffff).
    const lt = (tx.lockTime === undefined ? 0 : tx.lockTime) >>> 0;
    const allFinal = inputs.every(x => x.sequence === 0xffffffff);
    const lockTime = lt === 0 ? { kind: 'none', value: 0, ignored: false }
        : { kind: lt < 500000000 ? 'height' : 'time', value: lt, ignored: allFinal };

    return {
        inputs, totalIn, sending, changeBack, changeUnverified, destinations, fee,
        leaving: fee === null ? null : sending + fee,
        lockTime,
        rbf: inputs.some(x => x.sequence < 0xfffffffe)
    };
}

function _psbtBtc(sats) {
    return (Number(sats) / 1e8).toFixed(8) + ' BTC';
}

/* "What this transaction does" card and the list of inputs being spent. */
function _psbtSummaryHtml(s, feeRate) {
    const row = (label, value, cls) =>
        '<div class="psbt-sum-row' + (cls ? ' ' + cls : '') + '"><span class="psbt-sum-label">' + label + '</span><span class="psbt-sum-value">' + value + '</span></div>';
    const sats = (v) => '<span class="psbt-sum-sats">' + Number(v).toLocaleString() + ' sats</span>';
    let html = '<div class="psbt-summary">';
    html += row('Sending to ' + s.destinations + ' destination' + (s.destinations === 1 ? '' : 's'), _psbtBtc(s.sending) + sats(s.sending));
    html += row('Mining fee' + (s.fee !== null && feeRate ? ' <span class="psbt-sum-hint">&middot; about ' + _psbtEscape(String(feeRate)) + ' sat/vB</span>' : ''),
        s.fee === null ? 'unknown' : _psbtBtc(s.fee) + sats(s.fee));
    html += row('Total leaving your wallet', s.leaving === null ? 'unknown (an input amount is missing)' : _psbtBtc(s.leaving) + sats(s.leaving), 'psbt-sum-total');
    if (s.changeBack > 0n) html += row('&#10003; Coming back to your wallet (change, verified)', _psbtBtc(s.changeBack) + sats(s.changeBack));
    if (s.changeUnverified > 0n) html += row('Change you must check', _psbtBtc(s.changeUnverified) + sats(s.changeUnverified), 'psbt-sum-warn');
    html += '</div>';

    const n = s.inputs.length;
    html += '<details class="psbt-inputs"><summary>Spending ' + n + ' input' + (n === 1 ? '' : 's') +
        (s.totalIn !== null ? ' &middot; ' + _psbtBtc(s.totalIn) : '') + '</summary>';
    s.inputs.forEach(x => {
        const notes = [];
        if (x.wallet) notes.push('Saved wallet &ldquo;' + _psbtEscape(x.wallet) + '&rdquo; &middot; ' + (x.path.charAt(0) === '1' ? 'change' : 'receive') + ' #' + _psbtEscape(x.path.split('/')[1]));
        if (x.finalized) notes.push('Already fully signed');
        else if (x.sigs && x.sigs.multisig) notes.push(x.sigs.multisig + ' multisig &middot; ' + x.sigs.have + ' of ' + x.sigs.need + ' signatures so far');
        else if (x.sigs && x.sigs.have) notes.push('Already signed');
        if (x.relLock) notes.push('<span class="psbt-sum-warn-text">Locked until ' + (x.relLock.blocks
            ? Number(x.relLock.blocks).toLocaleString() + ' blocks'
            : _psbtDuration(x.relLock.seconds)) + ' after these coins confirmed</span>');
        html += '<div class="psbt-input-row">' +
            '<div class="psbt-input-head"><span class="psbt-input-idx">Input ' + x.index + '</span>' +
            '<span class="psbt-input-amt">' + (x.amount === null ? 'amount unknown' : _psbtBtc(x.amount)) + '</span></div>' +
            '<div class="psbt-input-addr">' + _psbtEscape(x.address || '(address unknown)') + '</div>' +
            (notes.length ? '<div class="psbt-input-notes">' + notes.join(' &middot; ') + '</div>' : '') +
        '</div>';
    });
    html += '</details>';
    return html;
}

function _psbtDuration(seconds) {
    const h = seconds / 3600;
    return h >= 48 ? 'about ' + Math.round(h / 24) + ' days' : 'about ' + Math.max(1, Math.round(h)) + ' hour' + (Math.round(h) === 1 ? '' : 's');
}

/* Lock time and replace-by-fee rows for the fee section. */
function _psbtLockRowsHtml(s) {
    const row = (label, value) => '<div class="psbt-review-row"><span class="psbt-review-label">' + label + '</span><span class="psbt-review-value">' + value + '</span></div>';
    const lt = s.lockTime;
    let lock;
    if (lt.kind === 'none') lock = 'None';
    else if (lt.ignored) lock = (lt.kind === 'height' ? 'Block ' + lt.value.toLocaleString() : _psbtEscape(new Date(lt.value * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC')) +
        ' <span class="psbt-sum-hint">(has no effect: every input is final)</span>';
    else if (lt.kind === 'height') lock = 'Not before block ' + lt.value.toLocaleString() +
        ' <span class="psbt-sum-hint">(wallets normally set this to the current block; a much higher number delays the transaction)</span>';
    else lock = 'Not before ' + _psbtEscape(new Date(lt.value * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC');
    let html = row('Lock time', lock);
    html += row('Replace-by-fee', s.rbf
        ? 'Yes <span class="psbt-sum-hint">(the fee can be raised later if it confirms slowly)</span>'
        : 'Not signalled');
    const locked = s.inputs.filter(x => x.relLock);
    if (locked.length) {
        html += '<div class="psbt-alert warning" style="margin-top: 0.5rem;"><strong>&#9888; Time-locked input' + (locked.length > 1 ? 's' : '') + ':</strong> ' +
            locked.map(x => 'input ' + x.index + ' can&rsquo;t be mined until ' + (x.relLock.blocks
                ? Number(x.relLock.blocks).toLocaleString() + ' blocks'
                : _psbtDuration(x.relLock.seconds)) + ' after its coins confirmed').join('; ') +
            '. Expected for a timelocked inheritance or recovery path; otherwise check with your wallet app before signing.</div>';
    }
    return html;
}

/* Banner: which saved wallets the inputs come from (see _psbtSavedWalletCheck). */
function _psbtSavedWalletBannerHtml(auditResult) {
    const sw = auditResult.savedWallets;
    if (!sw) return '';
    if (sw.error) {
        return '<div class="psbt-alert warning"><strong>Saved wallets not checked:</strong> ' + _psbtEscape(sw.error) + '</div>';
    }
    if (!sw.count) {
        if (_psbtHwMode) return '';   // temporary session: there is no vault to save wallets in
        return '<div class="psbt-quiet-note">Tip: save your wallet in the <strong>Output Descriptor</strong> tool, and SafeKeep will show which of your wallets each transaction spends from.</div>';
    }
    const total = sw.inputs.length;
    const counts = new Map();
    sw.inputs.forEach(x => { if (x.wallet) counts.set(x.wallet, (counts.get(x.wallet) || 0) + 1); });
    const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
    const names = Array.from(counts.entries()).map(([name, n]) =>
        '<strong>“' + _psbtEscape(name) + '”</strong>' + (counts.size > 1 ? ' (' + plural(n, 'input') + ')' : ''));
    const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
    const unmatched = sw.unmatchedInputs.length;

    if (!counts.size) {
        return '<div class="psbt-alert warning"><strong>&#9888; Not from a saved wallet:</strong> ' +
            (total === 1 ? 'the input doesn&rsquo;t' : 'none of the ' + total + ' inputs') +
            ' match any of your saved wallets. If you meant to spend from one of them, don&rsquo;t sign: check the transaction in your wallet app.</div>';
    }
    if (unmatched) {
        return '<div class="psbt-alert warning"><strong>&#9888; Partly from a saved wallet:</strong> spends from your saved wallet' +
            (counts.size > 1 ? 's ' : ' ') + list + ', but ' +
            (unmatched === 1 ? 'input ' + sw.unmatchedInputs[0] + ' doesn&rsquo;t'
                             : 'inputs ' + sw.unmatchedInputs.join(', ') + ' (' + unmatched + ' of ' + total + ') don&rsquo;t') +
            ' match any saved wallet. Make sure you meant to spend ' + (unmatched === 1 ? 'it' : 'them') + '.</div>';
    }
    return '<div class="psbt-alert success"><strong>&#10003; Spends from your saved wallet' + (counts.size > 1 ? 's' : '') + '</strong> ' + list +
        (counts.size === 1 && total > 1 ? ' (all ' + total + ' inputs)' : '') + '.</div>';
}

/**
 * Build the review-phase HTML from audit results.
 */
function _psbtBuildReviewHtml(tx, auditResult) {
    let outputsHtml = '';

    // Group outputs by category for clear visual hierarchy
    const destinations = auditResult.outputs.filter(o => o.category === 'destination');
    const verifiedChange = auditResult.outputs.filter(o => o.category === 'verified-change');
    const unverifiedChange = auditResult.outputs.filter(o => o.category === 'unverified-change');
    const hijacked = auditResult.outputs.filter(o => o.category === 'hijack');

    // ======================================================
    // TRUST BOUNDARY DISCLAIMER
    // ======================================================
    // Shown on every review until the user has ticked every
    // destination verification checkbox. Once all destinations
    // are confirmed, _psbtOnVerifyToggle hides this banner to
    // reduce alert fatigue.
    // (The "Always cross-reference every destination address" banner that
    // used to open the review is gone: each destination's checkbox says it.)

    // ---- SAVED WALLETS: which of your wallets this spends from ----
    outputsHtml += _psbtSavedWalletBannerHtml(auditResult);

    // ---- SUMMARY: totals and the inputs being spent ----
    let summary = null;
    if (tx) {
        try {
            summary = _psbtTxSummary(tx, auditResult);
            outputsHtml += _psbtSummaryHtml(summary, auditResult.feeRate);
        } catch (e) {
            console.warn('[PSBT] Summary failed:', e);
            summary = null;
        }
    }

    // ---- HIJACK ALERT (top of review, impossible to miss) ----
    if (hijacked.length > 0) {
        const _spHijack = hijacked.some(o => o.silentPayment);
        const _alertTitle = _spHijack
            ? 'CRITICAL ALERT: SILENT PAYMENT OUTPUT FAILED VERIFICATION'
            : 'CRITICAL ALERT: CHANGE ADDRESS HIJACK DETECTED';
        const _alertBody = _spHijack
            ? 'A Silent Payment output could not be independently confirmed against your input keys, ' +
              'or the derived Taproot script does <strong>not match</strong> the scriptPubKey in this PSBT. ' +
              'The on-chain destination may differ from the sp1 address shown. ' +
              '<strong>Signing has been blocked to protect your funds.</strong>'
            : 'One or more outputs claim to be change (returning funds to your wallet) but the ' +
              'derived public key produces a <strong>different locking script</strong> than what ' +
              'the PSBT contains. This means the output address does NOT belong to your seed. ' +
              '<strong>Signing this transaction may send your funds to an attacker.</strong>';
        outputsHtml += `
            <div class="psbt-hijack-alert" style="background: rgba(220,38,38,0.12); border: 2px solid var(--skb-danger); border-radius: var(--skb-radius); padding: 1rem; margin-bottom: 1rem;">
                <div style="font-size: 1.125rem; font-weight: 700; color: var(--skb-danger); margin-bottom: 0.5rem;">
                    ${_alertTitle}
                </div>
                <div style="font-size: 0.875rem; color: var(--skb-text); line-height: 1.5;">
                    ${_alertBody}
                </div>
            </div>`;
    }

    // ======================================================
    // DESTINATION OUTPUTS — per-output Verification Cards
    // ======================================================
    // The user MUST tick the "I have independently verified" checkbox
    // on every non-change destination before the Sign button unlocks.
    // No "Select All" — friction is the entire point.
    if (destinations.length > 0) {
        outputsHtml += `<div style="font-size: 0.75rem; font-weight: 800; color: var(--skb-text-muted); text-transform: uppercase; letter-spacing: 0.08em; margin: 1rem 0 0.6rem;">
            ${destinations.length === 1 ? 'Destination Verification' : 'Destination Verifications (' + destinations.length + ')'}
        </div>`;

        destinations.forEach((out, idx) => {
            const sats = Number(out.amount).toLocaleString();
            const btcAmt = (Number(out.amount) / 1e8).toFixed(8);
            const addr = _psbtEscape(out.address || '(missing address)');
            const checksum = _psbtEscape(_psbtAddressChecksum(out.address || ''));
            const cardId = 'psbt-verify-card-' + idx;
            const checkId = 'psbt-verify-check-' + idx;
            const qrId = 'psbt-verify-qr-' + idx;

            // Silent Payment destinations: show a badge so the user understands
            // why the address is a long sp1... string, plus the cryptographically
            // verified on-chain Taproot address it resolves to.
            const spBadge = out.silentPayment
                ? `<span class="psbt-sp-badge" title="BIP-352 Silent Payment">&#9670; SILENT PAYMENT &#10003; verified</span>`
                : '';
            const spResolved = (out.silentPayment && out.taprootAddr)
                ? `<div class="psbt-sp-resolved"><span class="psbt-sp-resolved__label">Resolves to on-chain address (cryptographically verified)</span><span class="psbt-sp-resolved__addr">${_psbtEscape(out.taprootAddr)}</span></div>`
                : '';

            // An output the PSBT called "change" but that SafeKeep could not
            // prove returns to this seed. Say so plainly — this is exactly how
            // a compromised coordinator would try to disguise a theft.
            const ownNote = out.savedWallet
                ? `<div class="psbt-own-note">This is ${out.savedWallet.chain === 1 ? 'change' : 'receive'} address #${out.savedWallet.child} of your saved wallet <strong>“${_psbtEscape(out.savedWallet.name)}”</strong>. Check it anyway: this transaction moves funds between your wallets.</div>`
                : '';
            const claimNote = out.changeClaimRejected
                ? `<div style="margin: 0.4rem 0; padding: 0.45rem 0.6rem; border-left: 3px solid var(--skb-danger); background: rgba(220, 38, 38, 0.08); font-size: 0.8125rem; line-height: 1.45;"><strong>&#9888; Labeled as change, but NOT proven to be yours.</strong> ${_psbtEscape(out.auditDetail || '')} If this is not an address you intend to pay, do not sign.</div>`
                : '';

            outputsHtml += `
                <div class="psbt-verify-card${out.silentPayment ? ' psbt-verify-card--sp' : ''}" id="${cardId}" data-dest-index="${idx}">
                    <span class="psbt-verify-card__label">SENDING TO &mdash; Destination ${idx + 1} of ${destinations.length} ${spBadge}</span>
                    <div class="psbt-verify-card__addr">${addr}</div>
                    ${ownNote}
                    ${claimNote}
                    ${spResolved}
                    <div class="psbt-verify-card__row">
                        <div class="psbt-verify-card__col">
                            <div class="psbt-verify-card__stat">
                                <span class="psbt-verify-card__stat-label">Checksum (first 6 / last 6)</span>
                                <span class="psbt-verify-card__checksum">${checksum}</span>
                            </div>
                            <div class="psbt-verify-card__stat">
                                <span class="psbt-verify-card__stat-label">Amount</span>
                                <span class="psbt-verify-card__stat-value">${btcAmt} BTC <span class="psbt-verify-card__sats">&middot; ${sats} sats</span></span>
                            </div>
                        </div>
                    </div>
                    <details class="psbt-verify-card__qrbox">
                        <summary>Show this address as a QR code</summary>
                        <div class="psbt-verify-card__qr">
                            <canvas id="${qrId}" width="160" height="160"></canvas>
                        </div>
                    </details>
                    <div class="psbt-compare">
                        <div class="psbt-compare__label">Compare with the address the recipient gave you</div>
                        <div class="psbt-compare__row">
                            <input type="text" class="skb-input" id="psbt-compare-input-${idx}" placeholder="Paste or scan the recipient&rsquo;s address" autocomplete="off" spellcheck="false" onkeydown="if (event.key === 'Enter') psbtCompareAddress(${idx})">
                            <button type="button" class="skb-btn" onclick="psbtCompareScan(${idx})">Scan QR</button>
                            <button type="button" class="skb-btn" onclick="psbtCompareAddress(${idx})">Compare</button>
                        </div>
                        <div id="psbt-compare-reader-${idx}" class="psbt-compare__reader" style="display: none;"></div>
                        <div id="psbt-compare-result-${idx}" class="psbt-compare__result" role="status" style="display: none;"></div>
                    </div>
                    <label class="psbt-verify-card__check" for="${checkId}">
                        <input type="checkbox" id="${checkId}" onchange="_psbtOnVerifyToggle(${idx})">
                        <span class="psbt-verify-card__check-label">
                            <strong>I have independently verified this destination address and amount.</strong><br>
                            <span style="font-weight: 600; color: var(--skb-text-muted); font-size: 0.8125rem;">
                                I have compared the full address above against an independent device (phone, hardware wallet, or second computer).
                            </span>
                        </span>
                    </label>
                </div>`;
        });
    } else {
        outputsHtml += `<div style="padding: 0.75rem; margin-bottom: 1rem; border: 1px dashed var(--skb-border); background: var(--skb-bg-input); color: var(--skb-text-muted); font-size: 0.875rem; text-align: center;">
            No external destinations detected in this transaction. All outputs are change.
        </div>`;
    }

    // ======================================================
    // CHANGE OUTPUTS — clearly labeled, no checkbox required
    // ======================================================
    const anyChange = verifiedChange.length + unverifiedChange.length;
    // Verified change is routine: one line each, details on demand. Change
    // that couldn't be verified stays fully open below, with its heading.
    if (unverifiedChange.length > 0) {
        outputsHtml += `<div style="font-size: 0.75rem; font-weight: 800; color: var(--skb-text-muted); text-transform: uppercase; letter-spacing: 0.08em; margin: 1rem 0 0.5rem;">
            Returning to Your Vault (Change)
        </div>`;
    } else if (anyChange > 0) {
        outputsHtml += `<div style="margin-top: 1rem;"></div>`;
    }

    verifiedChange.forEach(out => {
        const sats = Number(out.amount).toLocaleString();
        const btcAmt = (Number(out.amount) / 1e8).toFixed(8);
        const addr = _psbtEscape(out.address || '');
        outputsHtml += `
            <details class="psbt-change-card psbt-change-card--line">
                <summary class="psbt-change-card__label">
                    <span class="tag">&#10003; VERIFIED</span>
                    Change: ${btcAmt} BTC back to your wallet${out.savedWallet ? ` (“${_psbtEscape(out.savedWallet.name)}”)` : ''}
                </summary>
                <div style="font-family: var(--skb-mono); font-size: 0.8125rem; word-break: break-all; color: var(--skb-text); margin-top: 0.4rem;">${addr}</div>
                <div style="font-family: var(--skb-mono); font-size: 0.8125rem; font-weight: 700; color: var(--skb-text); margin-top: 0.25rem;">${sats} sats (${btcAmt} BTC)</div>
                <div style="font-size: 0.6875rem; color: var(--skb-text-dim); margin-top: 0.2rem; font-family: var(--skb-mono);">${_psbtEscape(out.derivPath || '')}</div>
                ${out.savedWallet ? `<div class="psbt-own-note">Saved wallet <strong>“${_psbtEscape(out.savedWallet.name)}”</strong>, ${out.savedWallet.chain === 1 ? 'change' : 'receive'} address #${out.savedWallet.child}</div>` : ''}
            </details>`;
    });

    if (unverifiedChange.length > 0) {
        outputsHtml += `<div style="font-size: 0.75rem; font-weight: 800; color: #ffc107; text-transform: uppercase; letter-spacing: 0.08em; margin: 1rem 0 0.5rem;">
            &#9888; Change Output(s) &mdash; Manual Verification Required
        </div>`;
    }

    unverifiedChange.forEach(out => {
        const sats = Number(out.amount).toLocaleString();
        const btcAmt = (Number(out.amount) / 1e8).toFixed(8);
        const addr = _psbtEscape(out.address || '');
        const detail = _psbtEscape(out.auditDetail || '');
        outputsHtml += `
            <div class="psbt-change-card unverified">
                <div class="psbt-change-card__label" style="color: #ffc107;">
                    CHANGE &mdash; ${out.unusualPath ? 'UNUSUAL ADDRESS' : 'UNVERIFIED' + (out.noSeed ? '' : ' (DIET PSBT)')}
                    <span class="tag">&#9888; MANUAL CHECK</span>
                </div>
                <div style="font-family: var(--skb-mono); font-size: 0.8125rem; word-break: break-all; color: var(--skb-text); font-weight: 700;">${addr}</div>
                <div style="font-family: var(--skb-mono); font-size: 0.8125rem; font-weight: 700; color: var(--skb-text); margin-top: 0.25rem;">${sats} sats (${btcAmt} BTC)</div>
                <div style="font-size: 0.6875rem; color: var(--skb-text-dim); font-family: var(--skb-mono); margin-top: 0.2rem;">${_psbtEscape(out.derivPath || '')}</div>
                ${out.unusualPath ? `<div class="psbt-diet-warning">
                    <strong>&#9888; Your wallet app may never find this</strong>
                    It goes to your own keys, but ${_psbtEscape(out.unusualPath)}.
                    Unless you set this up yourself, don&rsquo;t sign.
                </div>` : `<div class="psbt-diet-warning">
                    <strong>&#9888; Manual Verification Required</strong>
                    ${out.noSeed ? 'No seed is loaded, so SafeKeep can&rsquo;t verify the change address itself.'
                        : `This PSBT lacks the metadata needed to auto-verify the change address
                    (e.g. BlueWallet BBQR "diet" exports omit cosigner pubkeys and witnessScript).`}
                    You <u>MUST</u> open your coordinator (Sparrow, BlueWallet, Nunchuk, etc.)
                    and confirm that the address shown above matches the next change address
                    of your wallet before signing.
                    <div style="margin-top: 0.3rem; font-weight: 400; color: var(--skb-text-muted); font-size: 0.6875rem;">${detail}</div>
                </div>`}
            </div>`;
    });

    // ---- HIJACKED OUTPUTS ----
    if (hijacked.length > 0) {
        outputsHtml += `<div style="font-size: 0.75rem; font-weight: 800; color: var(--skb-danger); text-transform: uppercase; letter-spacing: 0.08em; margin: 1rem 0 0.5rem;">Hijacked Outputs</div>`;
        hijacked.forEach(out => {
            const sats = Number(out.amount).toLocaleString();
            const btcAmt = (Number(out.amount) / 1e8).toFixed(8);
            const addr = _psbtEscape(out.address || '');
            outputsHtml += `
                <div class="psbt-change-card hijacked">
                    <div class="psbt-change-card__label" style="color: var(--skb-danger);">
                        HIJACK <span class="tag">SCRIPT MISMATCH</span>
                    </div>
                    <div style="font-family: var(--skb-mono); font-size: 0.8125rem; word-break: break-all; color: var(--skb-danger);">${addr}</div>
                    <div style="font-family: var(--skb-mono); font-size: 0.8125rem; font-weight: 700; color: var(--skb-text); margin-top: 0.25rem;">${sats} sats (${btcAmt} BTC)</div>
                    <div style="font-size: 0.8125rem; color: var(--skb-danger); margin-top: 0.35rem; line-height: 1.4;">${_psbtEscape(out.auditDetail || '')}</div>
                    <div style="font-size: 0.6875rem; color: var(--skb-text-dim); font-family: var(--skb-mono);">${_psbtEscape(out.derivPath || '')}</div>
                </div>`;
        });
    }

    // ---- FEE ----
    let feeHtml = '';
    // Routine details (fee rate, lock time, replace-by-fee) go under one
    // "Details" line; warnings stay outside it, and anything unusual opens it.
    let feeRowsHtml = '';
    if (auditResult.fee !== null) {
        const feeSats = Number(auditResult.fee).toLocaleString();
        const feeBtc = (Number(auditResult.fee) / 1e8).toFixed(8);
        feeRowsHtml = `
            <div class="psbt-review-row">
                <span class="psbt-review-label">Mining Fee</span>
                <span class="psbt-review-value primary">${feeSats} sats (${feeBtc} BTC)</span>
            </div>
            <div class="psbt-review-row">
                <span class="psbt-review-label">Fee Rate</span>
                <span class="psbt-review-value">${auditResult.feeRate || '?'} sat/vB <span style="font-size: 0.75rem; opacity: 0.7;">(approx. &mdash; estimated from the size the transaction will have once signed)</span></span>
            </div>`;
        // Absurd-fee guard. A coordinator bug, a typo, or a malicious PSBT can
        // set a fee of whole bitcoins; it would otherwise render like any other
        // number. 5% of the value being spent is far above any normal fee.
        const feeN = Number(auditResult.fee), inN = Number(auditResult.totalIn || 0n);
        if (feeN < 0) {
            feeHtml += `<div class="psbt-alert error" style="margin-top: 0.5rem;"><strong>&#9888; Invalid transaction:</strong> outputs exceed inputs by ${(-feeN).toLocaleString()} sats. Do not sign.</div>`;
        } else if (inN > 0 && feeN * 20 >= inN) {
            const pct = ((feeN / inN) * 100).toFixed(1);
            feeHtml += `<div class="psbt-alert error" style="margin-top: 0.5rem;"><strong>&#9888; UNUSUALLY HIGH FEE:</strong> ${feeBtc} BTC is ${pct}% of the ${(inN / 1e8).toFixed(8)} BTC being spent. Normal fees are a tiny fraction of that. Confirm this fee on your coordinator before signing &mdash; if it is not what you intended, do not sign.</div>`;
        }
    } else {
        const mism = auditResult.prevTxMismatchInputs || [];
        feeHtml = mism.length
            ? `<div class="psbt-alert error"><strong>&#9888; Fee unknown, and the PSBT doesn&rsquo;t add up:</strong> the previous transaction included for input ${mism.join(', ')} is not the one it spends. Don&rsquo;t sign: create the transaction again in your wallet.</div>`
            : `<div class="psbt-alert warning">Cannot calculate the fee: the PSBT doesn&rsquo;t include the amount of every input it spends.</div>`;
    }
    if (summary) {
        const lt = summary.lockTime;
        const unusual = (lt.kind !== 'none' && !lt.ignored) || summary.inputs.some(x => x.relLock);
        feeHtml += '<details class="psbt-details"' + (unusual ? ' open' : '') + '><summary>Details: fee rate, lock time, replace-by-fee</summary>' +
            feeRowsHtml + _psbtLockRowsHtml(summary) + '</details>';
    } else {
        feeHtml = feeRowsHtml + feeHtml;   // no summary to show the fee in: keep it here
    }

    // ---- AUDIT SUMMARY ----
    const totalOuts = auditResult.outputs.length;
    const nDest = destinations.length;
    const nVerified = verifiedChange.length;
    const nUnverified = unverifiedChange.length;
    const nHijack = hijacked.length;

    let summaryHtml = `<div style="font-size: 0.8125rem; color: var(--skb-text-muted); margin-top: 0.75rem; padding: 0.6rem 0.75rem; background: var(--skb-bg-input); border-radius: var(--skb-radius-sm); line-height: 1.6;">`;
    summaryHtml += `<strong>Audit Summary:</strong> ${totalOuts} output${totalOuts !== 1 ? 's' : ''} &mdash; `;
    summaryHtml += `${nDest} destination`;
    if (nVerified > 0) summaryHtml += `, ${nVerified} verified change`;
    if (nUnverified > 0) summaryHtml += `, <span style="color: #ffc107;">${nUnverified} unverified change</span>`;
    if (nHijack > 0) summaryHtml += `, <span style="color: var(--skb-danger); font-weight: 700;">${nHijack} HIJACKED</span>`;
    summaryHtml += `</div>`;

    // The counts are only worth a line when something isn't routine.
    if (nUnverified > 0 || nHijack > 0) outputsHtml += summaryHtml;

    // Also return the destination list so the caller can render QR codes
    // and reset the verification gate state.
    return { outputsHtml, feeHtml, destinations };
}

