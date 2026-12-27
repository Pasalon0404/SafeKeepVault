// ============================================================
//  SKScanner — SafeKeep QR Scanner Engine (jsQR)
//
//  Replaces html5-qrcode with direct getUserMedia + jsQR.
//  jsQR natively exposes code.binaryData (Uint8ClampedArray)
//  giving us clean, un-mangled bytes for Compact SeedQR.
//
//  Usage:
//    var scanner = SKScanner.create('my-reader-div', myStopFunction);
//    scanner.start({ fps: 10 }, function(text, binaryData) {
//        // text        = decoded string (same as code.data)
//        // binaryData  = Uint8ClampedArray of raw QR bytes
//        scanner.stop();  // call when done (or let it keep scanning)
//    }).catch(function(err) { ... });
//    scanner.stop();  // always safe to call, even if not scanning
// ============================================================
var SKScanner = (function() {

    // Scanners whose camera is on or opening, for stopAll().
    var _activeInstances = [];

    /**
     * onLeave: the tool's own stop function (stops this scanner and closes its
     * camera panel). Called when the camera has to go off without the user
     * pressing Cancel: leaving the screen, locking, or its panel being hidden.
     */
    function create(containerId, onLeave) {
        var video = null;
        var canvas = null;
        var ctx = null;
        var stream = null;
        var animFrameId = null;
        var scanning = false;
        var run = 0;            // goes up on every start and stop
        var lastScanTime = 0;
        var instance = null;
        // QR chunks already read in this scan: each new one plays the hover
        // tick, so the user hears a static QR land and an animated QR's
        // frames come in. Repeats (a static QR held in view, an animated QR
        // looping) stay silent. Only a 32-bit FNV-1a hash of each chunk is
        // kept, never the text (it may be a seed), and only until stop().
        // A hash collision just skips one tick.
        var seenChunks = null;
        function _chunkHash(str) {
            var h = 0x811c9dc5;
            for (var i = 0; i < str.length; i++) {
                h ^= str.charCodeAt(i);
                h = Math.imul(h, 0x01000193);
            }
            return (h >>> 0) + ':' + str.length;
        }

        function start(config, onSuccess) {
            var decodeFps = (config && config.fps) || 6;  // QR decode throttle (default 6 Hz)
            var decodeInterval = 1000 / decodeFps;
            var container = document.getElementById(containerId);
            if (!container) return Promise.reject(new Error('Container not found: ' + containerId));

            // Clean up any previous session
            stop();
            _activeInstances.push(instance);
            var thisRun = run;
            container.innerHTML = '';
            seenChunks = new Set();

            // Disable backdrop-filter blur on lock overlay while scanning
            var lockOverlay = document.getElementById('vault-lock-overlay');
            if (lockOverlay) lockOverlay.setAttribute('data-scanner-active', '1');

            // Create video element (camera feed)
            video = document.createElement('video');
            video.setAttribute('playsinline', '');
            video.setAttribute('autoplay', '');
            video.setAttribute('muted', '');
            video.style.width = '100%';
            video.style.borderRadius = '8px';
            container.appendChild(video);

            // Hidden canvas for frame capture
            canvas = document.createElement('canvas');
            canvas.style.display = 'none';
            container.appendChild(canvas);
            ctx = canvas.getContext('2d', { willReadFrequently: true });

            // Request high-resolution stream for dense/compact QR codes
            return navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: 'environment',
                    width:  { ideal: 1280 },
                    height: { ideal: 720 }
                }
            }).then(function(mediaStream) {
                // Stopped while the camera was still opening: turn it off again.
                if (run !== thisRun) {
                    mediaStream.getTracks().forEach(function(t) { t.stop(); });
                    return;
                }
                stream = mediaStream;
                video.srcObject = stream;
                scanning = true;

                return new Promise(function(resolve) {
                    video.onloadedmetadata = function() {
                        if (run !== thisRun) { resolve(); return; }
                        video.play();
                        canvas.width = video.videoWidth;
                        canvas.height = video.videoHeight;
                        // Bring the camera view on screen (its size is known now).
                        if (typeof skui_reveal === 'function') skui_reveal(container);

                        // Video preview runs at native framerate (smooth).
                        // QR decode is throttled to decodeFps (CPU-friendly).
                        function tick() {
                            if (!scanning) return;
                            // Its panel was hidden (another tab, another screen).
                            if (!container.getClientRects().length) { leave(); return; }
                            animFrameId = requestAnimationFrame(tick);

                            var now = performance.now();
                            if (now - lastScanTime < decodeInterval) return; // skip decode this frame
                            lastScanTime = now;

                            if (video.readyState === video.HAVE_ENOUGH_DATA) {
                                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                                var imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                                var code = window.jsQR(imageData.data, imageData.width, imageData.height, {
                                    inversionAttempts: 'dontInvert'
                                });
                                if (code) {
                                    // code.data       = decoded text string
                                    // code.binaryData = Uint8ClampedArray of raw bytes
                                    var chunk = _chunkHash(code.data || '');
                                    if (seenChunks && !seenChunks.has(chunk) && seenChunks.size < 5000) {
                                        seenChunks.add(chunk);
                                        try { if (window.skui_audio) skui_audio.scanTick(); } catch (e) { /* sound is optional */ }
                                    }
                                    onSuccess(code.data, code.binaryData);
                                }
                            }
                        }
                        animFrameId = requestAnimationFrame(tick);
                        resolve();
                    };
                });
            }, function(err) {
                if (run === thisRun) throw err;   // no error for a scan already stopped
            });
            // Caller handles .catch() for camera permission errors
        }

        function stop() {
            scanning = false;
            run++;
            if (animFrameId) { cancelAnimationFrame(animFrameId); animFrameId = null; }
            if (stream) { stream.getTracks().forEach(function(t) { t.stop(); }); stream = null; }
            if (video) { video.srcObject = null; video.remove(); video = null; }
            if (canvas) { canvas.remove(); canvas = null; }
            ctx = null;
            seenChunks = null;

            // Re-enable backdrop-filter blur when no scanners are active
            var lockOverlay = document.getElementById('vault-lock-overlay');
            if (lockOverlay) lockOverlay.removeAttribute('data-scanner-active');

            // Remove from active list
            var idx = _activeInstances.indexOf(instance);
            if (idx !== -1) _activeInstances.splice(idx, 1);
        }

        function leave() {
            if (onLeave) { try { onLeave(); } catch (_) {} }
            stop();     // off whatever the tool's own function did
        }

        instance = { start: start, stop: stop, leave: leave };
        return instance;
    }

    /**
     * Turn off every camera and close its panel: leaving a screen (showState),
     * locking, and switching panels on the lock screen.
     */
    function stopAll() {
        var copy = _activeInstances.slice();
        copy.forEach(function(inst) { inst.leave(); });
        _activeInstances.length = 0;
    }

    return { create: create, stopAll: stopAll };
})();


