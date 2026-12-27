// ---- Active Network Monitor + Tamper-Evident Tripwire (OPSEC) ----
// Detects if the browser has any network connectivity. If the device
// has EVER been online during this session, the integrity latch trips
// permanently — even if the connection drops back offline.
var _sessionCompromised = false;

function _skui_updateNetworkStatus() {
    var dot = document.getElementById('status-network-dot');
    var label = document.getElementById('status-network-label');
    var indicator = document.getElementById('status-network-indicator');
    if (!dot || !label || !indicator) return;

    if (navigator.onLine) {
        // BREACH — network connectivity detected
        _sessionCompromised = true;  // permanent latch
        indicator.classList.add('status-danger');
        dot.classList.remove('pulse');
        label.textContent = 'NETWORK IS ONLINE \u2013 PRIVACY AT RISK';
    } else {
        // Offline — but check if session was ever compromised
        indicator.classList.remove('status-danger');
        dot.classList.add('pulse');
        label.textContent = 'AIR-GAPPED';
    }

    // Always update integrity indicator after network state change
    _skui_updateIntegrity();
}

function _skui_updateIntegrity() {
    var dot = document.getElementById('status-integrity-dot');
    var label = document.getElementById('status-integrity-label');
    var indicator = document.getElementById('status-integrity-indicator');
    if (!dot || !label || !indicator) return;

    if (_sessionCompromised) {
        // Permanent: once tripped, never returns to verified
        indicator.classList.add('status-danger');
        label.textContent = 'INTEGRITY COMPROMISED';
    } else {
        indicator.classList.remove('status-danger');
        label.textContent = 'INTEGRITY VERIFIED';
    }
}

window.addEventListener('online', _skui_updateNetworkStatus);
window.addEventListener('offline', _skui_updateNetworkStatus);
document.addEventListener('DOMContentLoaded', _skui_updateNetworkStatus);


// ---- Peripheral Lock Watchdog ----
// Monitors WebUSB, WebHID, and Bluetooth for any new device connections
// after initial boot. Once tripped, the latch is permanent for the session.
var _peripheralBreached = false;

function _skui_tripPeripheral(reason) {
    if (_peripheralBreached) return;  // already latched
    _peripheralBreached = true;
    console.error('[BREACH] Peripheral connected: ' + reason);
    var dot = document.getElementById('status-peripheral-dot');
    var label = document.getElementById('status-peripheral-label');
    var indicator = document.getElementById('status-peripheral-indicator');
    if (!dot || !label || !indicator) return;
    indicator.classList.add('status-danger');
    dot.classList.remove('pulse');
    label.textContent = 'PERIPHERAL BREACH';
}

document.addEventListener('DOMContentLoaded', function() {
    // WebUSB — detect any USB device connection after boot
    if (navigator.usb && typeof navigator.usb.addEventListener === 'function') {
        navigator.usb.addEventListener('connect', function(e) {
            _skui_tripPeripheral('USB device connected: ' + (e.device.productName || 'unknown'));
        });
    }
    // WebHID — detect any HID device connection after boot
    if (navigator.hid && typeof navigator.hid.addEventListener === 'function') {
        navigator.hid.addEventListener('connect', function(e) {
            _skui_tripPeripheral('HID device connected: ' + (e.device.productName || 'unknown'));
        });
    }
    // Web Bluetooth — no persistent connect event, but monitor availability changes
    if (navigator.bluetooth && typeof navigator.bluetooth.addEventListener === 'function') {
        navigator.bluetooth.addEventListener('availabilitychanged', function(e) {
            if (e.value) _skui_tripPeripheral('Bluetooth adapter became available');
        });
    }
    // Gamepad API — catches game controllers and some HID peripherals
    window.addEventListener('gamepadconnected', function(e) {
        _skui_tripPeripheral('Gamepad connected: ' + (e.gamepad.id || 'unknown'));
    });
    // MediaDevices — catches webcams, microphones, and other media peripherals
    // that WebUSB doesn't see (standard OS-class devices)
    if (navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
        navigator.mediaDevices.addEventListener('devicechange', function() {
            navigator.mediaDevices.enumerateDevices().then(function(devices) {
                _skui_tripPeripheral('Media device change detected (' + devices.length + ' devices enumerated)');
            }).catch(function() {
                _skui_tripPeripheral('Media device change detected (enumeration failed)');
            });
        });
    }
    console.log('[Watchdog] Peripheral monitoring active (USB, HID, Bluetooth, Media, Gamepad)');
});


// ---- Sandbox Export Watchdog (frontend canary) ----
// Honest scope: this is a UI-layer tripwire for browser-sandbox file-export
// APIs. It does NOT verify host-disk mount state — that's enforced at the
// kernel/udev/polkit layer by safekeep-harden.sh (nvme/ahci blacklist,
// udisks2 automount denial). The watchdog catches the only two browser
// APIs from which UI code can write to the user's filesystem outside the
// sanctioned Reliquary Watcher daemon flow:
//   1. _silentDownload (Blob → <a download> click)
//   2. showDirectoryPicker (File System Access API, outside sanctioned mount)
// If a UI regression accidentally routes a sensitive export through either
// path, the indicator latches to SANDBOX BREACH and never untrips.
var _storageBreached = false;
var _storageAllowedPaths = ['/media/transfer', '/media/.safekeep-vault', '/tmp'];

// Whitelist flag: set to true by dashMountTransferDrive / archive_mount
// BEFORE calling showDirectoryPicker, cleared after the call resolves.
// The watchdog checks this flag and allows the picker through without
// tripping the breach alarm when it's a sanctioned mount operation.
var _storageTransferMountActive = false;

function _skui_tripStorage(reason) {
    if (_storageBreached) return;  // already latched
    _storageBreached = true;
    console.error('[BREACH] Unauthorized sandbox export detected: ' + reason);
    var dot = document.getElementById('status-storage-dot');
    var label = document.getElementById('status-storage-label');
    var indicator = document.getElementById('status-storage-indicator');
    if (!dot || !label || !indicator) return;
    indicator.classList.add('status-danger');
    dot.classList.remove('pulse');
    label.textContent = 'SANDBOX BREACH';
}

// Wrap _silentDownload — the first of two sandbox-export tripwires.
// _silentDownload triggers a Blob → <a download> click, which on a
// non-kiosk browser would write a file to the user's Downloads folder.
// Production exports are supposed to route through the Reliquary Watcher
// daemon (SafeKeepOS.exportToTransfer) and bypass _silentDownload entirely.
// Any call into the wrapped function therefore signals a UI regression
// and latches the SANDBOX BREACH indicator.
(function() {
    var _origSilentDownload = null;

    // Poll for _silentDownload availability (injected by boot-entry.js)
    function _hookSilentDownload() {
        if (typeof window._silentDownload === 'function' && !_origSilentDownload) {
            _origSilentDownload = window._silentDownload;
            window._silentDownload = function(filename, content) {
                // ANY _silentDownload call trips the sandbox seal —
                // a blob download is a frontend-initiated file-system
                // write path that should never fire in production.
                _skui_tripStorage('_silentDownload invoked for: ' + (filename || 'unknown'));
                // Also check for path traversal attempts
                if (filename && (filename.indexOf('..') >= 0 || filename.indexOf('/') >= 0)) {
                    console.error('[BREACH] Path traversal in _silentDownload: ' + filename);
                }
                try {
                    return _origSilentDownload.call(this, filename, content);
                } catch (e) {
                    console.error('[BREACH] _silentDownload exception: ' + e.message);
                    throw e;
                }
            };
        }
    }

    // Wrap showDirectoryPicker — the second sandbox-export tripwire.
    // The File System Access API is the only other browser surface (besides
    // _silentDownload) from which UI code can write to the user's filesystem.
    // Invocations trip the sandbox seal UNLESS _storageTransferMountActive
    // is set, which means the call originates from our own Transfer Drive
    // mount workflow (dashMountTransferDrive → archive_mount). Any other
    // caller is treated as a UI regression and latches SANDBOX BREACH.
    if (typeof window.showDirectoryPicker === 'function') {
        var _origShowDirPicker = window.showDirectoryPicker.bind(window);
        window.showDirectoryPicker = async function(opts) {
            if (_storageTransferMountActive) {
                // Sanctioned mount — allow through without tripping
                console.log('[SANDBOX] showDirectoryPicker allowed (Transfer Drive mount in progress)');
            } else {
                // Unsanctioned — trip immediately
                _skui_tripStorage('showDirectoryPicker invoked (unsanctioned sandbox export path)');
            }
            try {
                var handle = await _origShowDirPicker(opts);
                console.log('[SANDBOX] Directory picker completed:', handle.name);
                return handle;
            } catch (e) {
                console.warn('[SANDBOX] Directory picker dismissed:', e.name);
                throw e;
            }
        };
    }

    // Monitor for rogue block device mounts via SafeKeepOS daemon polling
    var _lastKnownMounts = null;
    var _safekeepOSAvailable = false;
    function _pollMountChanges() {
        // Graceful degradation: check if SafeKeepOS exists at all
        if (!window.SafeKeepOS) {
            if (!_safekeepOSAvailable) return;  // already warned, skip silently
            // SafeKeepOS disappeared mid-session — shouldn't happen
            console.warn('[Watchdog] SafeKeepOS backend lost during session');
            _safekeepOSAvailable = false;
            return;
        }
        if (typeof window.SafeKeepOS.getMounts !== 'function') {
            // SafeKeepOS exists but getMounts not available — degrade gracefully
            return;
        }
        if (!_safekeepOSAvailable) {
            _safekeepOSAvailable = true;
            console.log('[Watchdog] SafeKeepOS mount monitoring connected');
        }
        try {
            var mounts = window.SafeKeepOS.getMounts();
            if (_lastKnownMounts === null) {
                _lastKnownMounts = mounts;  // baseline on first poll
                return;
            }
            // Detect new mounts that weren't present at baseline
            if (Array.isArray(mounts)) {
                mounts.forEach(function(m) {
                    var mountPath = m.mountpoint || m.path || '';
                    var isAllowed = _storageAllowedPaths.some(function(p) {
                        return mountPath.indexOf(p) === 0;
                    });
                    var wasKnown = _lastKnownMounts.some(function(k) {
                        return (k.mountpoint || k.path || '') === mountPath;
                    });
                    if (!wasKnown && !isAllowed) {
                        console.error('[BREACH] Rogue storage write detected at ' + mountPath + ' (' + (m.device || m.name || 'unknown') + ')');
                        _skui_tripStorage('New mount detected: ' + mountPath + ' (' + (m.device || m.name || 'unknown') + ')');
                    }
                });
                _lastKnownMounts = mounts;
            }
        } catch (e) {
            _skui_tripStorage('Mount poll exception: ' + e.message);
        }
    }

    document.addEventListener('DOMContentLoaded', function() {
        _hookSilentDownload();
        // Re-check periodically in case boot-entry.js loads late
        var hookInterval = setInterval(function() {
            _hookSilentDownload();
            if (_origSilentDownload) clearInterval(hookInterval);
        }, 1000);
        // Clear hook interval after 30s regardless
        setTimeout(function() { clearInterval(hookInterval); }, 30000);

        // Graceful degradation log for Live Server environments
        if (!window.SafeKeepOS) {
            console.warn('[Watchdog] SafeKeepOS backend not detected — mount monitoring disabled (Live Server mode)');
        }

        // Poll for mount changes every 5 seconds (if daemon available)
        setInterval(_pollMountChanges, 5000);

        console.log('[Watchdog] Sandbox export monitoring active');
    });
})();


