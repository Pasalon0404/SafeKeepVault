// =============================================
// Saved wallets — watch-only descriptors kept in the vault
// =============================================
// SafeKeepOS.saveSavedWallets stores the list in the encrypted vault
// (settings/saved-wallets.json); the PSBT Signer reads it through
// _savedWallets (see _psbtSavedWalletCheck). Only descriptors whose
// addresses can be worked out here are accepted, because a PSBT is matched
// by deriving the wallet's address at each input's and output's path.
var _savedWallets = [];   // [{ name, descriptor, added }], as stored
var _savedWalletsUnreadable = false;   // the last load failed: _savedWallets may be out of date
var _savedWalletsLoading = null;   // set while the PSBT Signer reads the list
var _descTabChosen = false;        // the page's first tab has been picked

/* Descriptor without its #checksum, to spot the same wallet saved twice. */
function _savedWalletBody(descriptor) {
    return String(descriptor || '').replace(/[\r\n]+/g, '').trim().replace(/#[0-9a-z]{8}$/i, '');
}

/* { parsed } for a descriptor that can be saved and matched, or { error }. */
function _savedWalletParse(descriptor) {
    var priv = _descImportPrivateCheck(descriptor || '');
    if (priv) return { error: priv };
    var p = _wrecParseDescriptor(descriptor);
    if (!p.ok) return { error: p.error || 'This descriptor couldn’t be read.' };
    if (p.kind === 'sp') return { error: 'A Silent Payment wallet can’t be saved here yet: the PSBT Signer checks Silent Payments on its own.' };
    if (p.addressNote) return { error: p.addressNote };
    return { parsed: p };
}

function _savedWalletSummary(p) {
    return p.script + (p.isMulti ? ' · ' + p.msM + '-of-' + p.msN + ' multisig' : '');
}

/* Why `name` can't be used for a saved wallet ('' if it can). Same rule as
   the vault's Wallets Watcher: 1-64 characters, no control characters, and
   not the name of another saved wallet (except the one at index `except`). */
function _savedWalletNameError(name, except) {
    if (!name) return 'Give the wallet a name first.';
    if (name.length > 64 || /[\x00-\x1f\x7f]/.test(name)) return 'Use a name of up to 64 characters.';
    for (var i = 0; i < _savedWallets.length; i++) {
        if (i !== except && _savedWallets[i].name.toLowerCase() === name.toLowerCase()) {
            return 'A saved wallet is already called “' + _savedWallets[i].name + '”. Choose another name.';
        }
    }
    return '';
}

/* Read the list from the vault (or memory off the boot drive) and redraw. */
async function savedWallets_load() {
    try {
        if (window.SafeKeepOS && typeof window.SafeKeepOS.loadSavedWallets === 'function') {
            var list = await window.SafeKeepOS.loadSavedWallets();
            // A failed read isn't an empty list: keep it as last loaded.
            _savedWalletsUnreadable = !!(window.SafeKeepOS.vaultListUnreadable && window.SafeKeepOS.vaultListUnreadable('wallets'));
            if (!_savedWalletsUnreadable) _savedWallets = list;
        }
    } catch (e) {
        console.warn('Saved wallets: could not load', e);
    }
    _descRenderSavedWallets();
    return _savedWallets;
}

async function _savedWalletsStore(list) {
    if (!window.SafeKeepOS || typeof window.SafeKeepOS.saveSavedWallets !== 'function') {
        return { saved: false, error: 'Saving wallets isn’t available here.' };
    }
    var r = await window.SafeKeepOS.saveSavedWallets(list, _savedWallets);
    if (r.saved) _savedWallets = list;
    if (r.changed) await savedWallets_load();
    _descRenderSavedWallets();
    return r;
}

function _descRenderSavedWallets() {
    var card = document.getElementById('desc-saved-wallets');
    var listEl = document.getElementById('desc-saved-list');
    if (!card || !listEl) return;
    var count = document.getElementById('desc-saved-count');
    var unread = _savedWalletsUnreadable
        ? '<div class="desc-saved-meta" role="alert" style="padding: 0.75rem 0; color: var(--skb-danger);">Your saved wallets couldn’t be read from the vault, so this list may be incomplete. They haven’t been changed. <button type="button" class="skb-btn" onclick="savedWallets_load()">Try again</button></div>' : '';
    if (count) count.textContent = _savedWallets.length ? ' (' + _savedWallets.length + ')' : '';
    if (!_savedWallets.length) {
        listEl.innerHTML = unread || '<div class="desc-saved-meta" style="padding: 0.75rem 0;">No saved wallets yet. Build a wallet on Build Single or Build Multi, or check one on Import, then use <b>Save this wallet</b>.</div>';
        return;
    }
    listEl.innerHTML = unread + _savedWallets.map(function(w, i) {
        var r = _savedWalletParse(w.descriptor);
        var meta = r.parsed ? _savedWalletSummary(r.parsed) : 'Can’t be read: ' + r.error;
        var addr = r.parsed ? 'First address: ' + r.parsed.firstAddress : '';
        return '<div class="desc-saved-row">' +
            '<div class="desc-saved-info">' +
                '<div class="desc-saved-name">' + _wrecEscape(w.name) + '</div>' +
                '<div class="desc-saved-meta">' + _wrecEscape(meta) + '</div>' +
                (addr ? '<div class="desc-saved-addr">' + _wrecEscape(addr) + '</div>' : '') +
            '</div>' +
            (r.parsed ? '<button type="button" class="skb-btn" onclick="desc_openSavedWallet(' + i + ')">Open</button>' : '') +
            (r.parsed && r.parsed.isMulti ? '<button type="button" class="skb-btn" onclick="dbk_make(' + i + ')">Encrypted backup</button>' : '') +
            '<button type="button" class="skb-btn" onclick="desc_startRenameSavedWallet(' + i + ')">Rename</button>' +
            '<button type="button" class="skb-btn" onclick="desc_removeSavedWallet(' + i + ')">Remove</button>' +
        '</div>';
    }).join('');
}

