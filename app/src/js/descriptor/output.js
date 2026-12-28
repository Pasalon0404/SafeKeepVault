// =============================================
// Copy / QR toggle (shared by both modes)
// =============================================
function desc_copyDescriptor() {
    if (!desc_state.currentDescriptor) return;
    navigator.clipboard.writeText(desc_state.currentDescriptor).then(function() {
        showStatus('Descriptor copied to clipboard.', 'success');
    });
}

function desc_exportTxt() {
    if (!desc_state.currentDescriptor) {
        showStatus('No descriptor to export. Generate one first.', 'error');
        return;
    }

    var descriptor = desc_state.currentDescriptor;
    var addresses = [];
    var addrListEl = document.getElementById('desc-address-list');
    if (addrListEl) {
        var addrDivs = addrListEl.querySelectorAll('div');
        for (var i = 0; i < addrDivs.length; i++) {
            var t = addrDivs[i].textContent.trim();
            if (t) addresses.push('  ' + t);
        }
    }

    var lines = [];
    lines.push('==========================================================');
    lines.push('  SAFEKEEP VAULT — CUSTOM OUTPUT DESCRIPTOR');
    lines.push('==========================================================');
    lines.push('');
    lines.push('Generated: ' + new Date().toISOString().replace('T', ' ').slice(0, 19));
    lines.push('');
    lines.push('----------------------------------------------------------');
    lines.push('  OUTPUT DESCRIPTOR');
    lines.push('----------------------------------------------------------');
    lines.push('');
    lines.push(descriptor);
    lines.push('');
    if (addresses.length > 0) {
        lines.push('----------------------------------------------------------');
        lines.push('  ADDRESS VERIFICATION (first ' + addresses.length + ' receive)');
        lines.push('----------------------------------------------------------');
        lines.push('');
        for (var j = 0; j < addresses.length; j++) {
            lines.push(addresses[j]);
        }
        lines.push('');
    }
    lines.push('==========================================================');
    lines.push('  Import this descriptor into Sparrow, Electrum, or any');
    lines.push('  descriptor-aware wallet coordinator as a watch-only wallet.');
    lines.push('==========================================================');

    var content = lines.join('\n');
    var ts = new Date().toISOString().replace(/[:\-T]/g, '').slice(0, 14);
    _descSaveFile('CUSTOM-DESCRIPTOR-' + ts + '.txt', content, 'text/plain');
}

// Save an export to the Transfer Drive, where the Transfer Hub and the
// Archive can see it. On the boot drive the drive must be mounted: the file
// is never written into the vault, where nothing could send it on. Without
// the boot drive (dev / demo build) and no drive mounted, it's a browser
// download. An earlier file with the same name is never overwritten.
async function _descSaveFile(filename, content, mimeType) {
    var s = document.getElementById('desc-export-status');
    if (s) { s.textContent = ''; s.style.display = 'none'; }
    var drive = window.vaultTransferDriveHandle;
    if (drive) {
        try {
            var name = (typeof _armResolveUniqueFilename === 'function')
                ? await _armResolveUniqueFilename(drive, filename) : filename;
            var fh = await drive.getFileHandle(name, { create: true });
            var w = await fh.createWritable();
            await w.write(content);
            await w.close();
            showStatus('Saved ' + name + ' to the Transfer Drive. Send it from the Transfer Hub.', 'success');
            if (typeof archive_refresh === 'function') {
                try { await archive_refresh(); } catch (_) { /* non-fatal */ }
            }
            return true;
        } catch (e) {
            showStatus('Saving to the Transfer Drive failed: ' + (e && e.message ? e.message : String(e)), 'error');
            return false;
        }
    }
    var os = window.SafeKeepOS;
    if (os && typeof os.isBootDrive === 'function' && os.isBootDrive()) {
        showStatus('Transfer Drive not mounted. Go back to the Dashboard, click Mount Transfer Drive, then export again.', 'error');
        return false;
    }
    var blob = new Blob([content], { type: mimeType });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    try {
        a.click();
    } finally {
        if (a.parentNode) a.parentNode.removeChild(a);
        setTimeout(function() { URL.revokeObjectURL(url); }, 0);
    }
    showStatus('Download started: ' + filename, 'success');
    return true;
}

// Bitcoin Core watch-only export: an `importdescriptors` JSON array with the
// <0;1> multipath split into receive (/0/*) and change (/1/*) descriptors.
// Conversion and safety checks live in shared/core-import.js.
function desc_exportCore() {
    if (!desc_state.currentDescriptor) {
        showStatus('No descriptor to export. Generate one first.', 'error');
        return;
    }
    var CI = window.CoreImport;
    if (!CI) { showStatus('Bitcoin Core export is unavailable in this build.', 'error'); return; }
    var fresh = document.getElementById('desc-core-new-wallet');
    var requests;
    try {
        requests = CI.buildCoreImport(desc_state.currentDescriptor, { timestamp: fresh && fresh.checked ? 'now' : 0 });
    } catch (e) {
        showStatus(e.message, 'error');
        return;
    }
    var ts = new Date().toISOString().replace(/[:\-T]/g, '').slice(0, 14);
    var filename = 'SAFEKEEP-CORE-IMPORT-' + ts + '.json';
    var cmds = document.getElementById('desc-core-cmds');
    if (cmds) cmds.textContent = CI.coreImportInstructions(filename).join('\n');
    var help = document.getElementById('desc-core-help');
    if (help) help.open = true;
    _descSaveFile(filename, JSON.stringify(requests, null, 2) + '\n', 'application/json');
}

// Address list export: the first N receive (and optionally change) addresses
// of the current descriptor as CSV. Addresses are worked out from the
// descriptor itself with the Wallet Record's parser, so every shape the
// tool builds is covered, and the first ones are checked against the list
// on screen before anything is saved.
var DESC_ADDR_EXPORT_MAX = 10000;

function _descShowAddrExport(show) {
    var box = document.getElementById('desc-addr-export');
    if (box) box.style.display = show ? 'block' : 'none';
}

/* Account-level nodes of a parsed descriptor, walked down to one chain
   (0 = receive, 1 = change) so each address is a single deriveChild(i).
   Returns null if a key's path has no such chain (e.g. fixed …/0/*). */
function _descChainNodes(keys, chain) {
    var HDKey = window.BtcMath.HDKey;
    var nodes = [];
    for (var k = 0; k < keys.length; k++) {
        var node = HDKey.fromExtendedKey(_descNormalizeXpub(keys[k].xpub));
        var steps = (keys[k].wildcardSuffix || '').split('/').filter(Boolean);
        if (steps[steps.length - 1] !== '*') throw new Error('key ' + (k + 1) + ' has no …/* address range');
        for (var i = 0; i < steps.length - 1; i++) {
            var mp = /^<(\d+);(\d+)>$/.exec(steps[i]);
            var idx;
            if (mp) idx = parseInt(chain === 0 ? mp[1] : mp[2], 10);
            else if (/^\d+$/.test(steps[i])) {
                idx = parseInt(steps[i], 10);
                // A fixed …/0/* is the receive chain only.
                if (i === steps.length - 2 && chain !== 0) return null;
            } else throw new Error('step "' + steps[i] + '" can’t be derived from a public key');
            node = node.deriveChild(idx);
        }
        nodes.push(node);
    }
    return nodes;
}

/* Rows [index, chain, path, address] for indexes 0 … count-1 of one chain. */
async function _descChainAddresses(parsed, chain, count, onProgress) {
    var nodes = _descChainNodes(parsed.keys, chain);
    if (!nodes) return null;
    var rows = [];
    for (var i = 0; i < count; i++) {
        var pubs = nodes.map(function(n) { return n.deriveChild(i).publicKey; });
        rows.push([i, chain === 0 ? 'receive' : 'change', chain + '/' + i,
                   _wrecAddressFromPubkeys(parsed.kind, parsed.sorted, parsed.msM, pubs)]);
        if (i % 200 === 199) {
            if (onProgress) onProgress(rows.length);
            await new Promise(function(r) { setTimeout(r, 0); });   // keep the page responsive
        }
    }
    return rows;
}

/* Addresses on screen ("m/0/i  address" rows), in order. */
function _descScreenAddresses() {
    var list = document.getElementById('desc-address-list');
    if (!list) return [];
    return Array.prototype.map.call(list.querySelectorAll('div'), function(d) {
        var parts = d.textContent.trim().split(/\s+/);
        return parts[parts.length - 1];
    });
}

async function desc_exportAddresses() {
    if (!desc_state.currentDescriptor) {
        showStatus('No descriptor to export. Generate one first.', 'error');
        return;
    }
    var countEl = document.getElementById('desc-addr-count');
    var raw = countEl ? String(countEl.value).trim() : '';
    var count = /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
    if (!(count >= 1 && count <= DESC_ADDR_EXPORT_MAX)) {
        showStatus('Enter how many addresses to export: a whole number from 1 to 10,000.', 'error');
        if (countEl) countEl.focus();
        return;
    }
    var withChange = !!(document.getElementById('desc-addr-change') || {}).checked;

    var parsed = _wrecParseDescriptor(desc_state.currentDescriptor);
    if (!parsed.ok) { showStatus(parsed.error || 'This descriptor couldn’t be read.', 'error'); return; }
    if (parsed.kind === 'sp') { showStatus('A Silent Payment wallet has a single static address, shown above. There is no list to export.', 'error'); return; }
    if (parsed.addressNote) { showStatus(parsed.addressNote, 'error'); return; }

    var btn = document.getElementById('desc-addr-export-btn');
    var label = btn ? btn.textContent : '';
    var total = count * (withChange ? 2 : 1);
    if (btn) btn.disabled = true;
    try {
        var done = 0;
        var progress = function(n) { if (btn) btn.textContent = 'Working out addresses… ' + Math.floor((done + n) / total * 100) + '%'; };
        var receive = await _descChainAddresses(parsed, 0, count, progress);
        done = count;
        var change = [];
        if (withChange) {
            change = await _descChainAddresses(parsed, 1, count, progress);
            if (!change) throw new Error('This descriptor has no change chain (its keys end in a fixed …/0/*). Uncheck the change addresses option.');
        }

        // Safety net: the first receive addresses must match the ones on screen.
        var screen = _descScreenAddresses();
        for (var s = 0; s < Math.min(screen.length, receive.length); s++) {
            if (screen[s] !== receive[s][3]) {
                throw new Error('Address ' + s + ' doesn’t match the one shown above, so nothing was saved. Generate the descriptor again and retry.');
            }
        }

        var lines = ['index,chain,path,address'];
        receive.concat(change).forEach(function(r) { lines.push(r.join(',')); });
        var ts = new Date().toISOString().replace(/[:\-T]/g, '').slice(0, 14);
        await _descSaveFile('SAFEKEEP-ADDRESSES-' + ts + '.csv', lines.join('\n') + '\n', 'text/csv');
    } catch (e) {
        showStatus('Address export failed: ' + e.message, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = label; }
    }
}

