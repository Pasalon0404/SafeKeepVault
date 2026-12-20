/**
 * demo-mode.js — the demo file (SafeKeep-Demo-vX.YY.html).
 *
 * The demo file (`npm run build:demo-file`) is the real app, fully working,
 * with your own seeds, as one HTML file to download and open from disk. It is
 * active only when the file's <head> sets window.SKV_DEMO = 'file' AND the
 * page is opened from file:. The release build (the USB flash drive's app)
 * never carries the marker: build-offline.mjs refuses to ship one that does.
 * There is no online demo: demo.safekeepbitcoin.com redirects to the
 * download page, and SKV_DEMO = true (the old online marker) turns nothing on.
 *
 * What the demo adds instead of the vault's offline protections:
 *   - A warning screen every time it opens, before anything else: it runs on
 *     a computer that may be online, so it isn't for real funds. Continue
 *     only after checking "I understand…". Never remembered.
 *   - A network banner that can't be closed: red while the browser says it's
 *     online, green when it's offline.
 *   - Nothing persists. The build's <head> replaces localStorage and
 *     sessionStorage with in-memory stores before any app code runs, and the
 *     vault itself is the in-memory dev mock. Closing the tab erases it all;
 *     Encrypted Backup (downloaded) is how to continue later.
 *   - The page can't send anything anywhere: its Content-Security-Policy
 *     has connect-src 'none', and it loads no third-party scripts.
 *   - A watermark on every printout: "Printed from the demo file".
 *   - Opened from a web address instead of from disk, it doesn't run at all:
 *     its first <head> script stops the page and says to save the file and
 *     open it from the computer (demoOpenedFromWeb, WRONG_PLACE_GUARD).
 */

/**
 * 'file' for the demo file (SKV_DEMO === 'file' opened from disk), or ''
 * (not a demo: the flash drive, a web page, or anything else).
 */
export function demoKind(win = (typeof window !== 'undefined' ? window : undefined)) {
    try {
        if (!win) return '';
        const p = win.location.protocol;
        if (win.SKV_DEMO === 'file' && p === 'file:') return 'file';
        return '';
    } catch (_) {
        return '';
    }
}

export function isDemoActive(win) {
    return demoKind(win) !== '';
}

/**
 * True when the demo file was opened from a web address (http:, https: or
 * anything but file:). It must not run there: whoever runs the site could
 * have changed it, and the warning screen and banner are only for file:.
 * The demo file's first <head> script (WRONG_PLACE_GUARD, added by
 * build-offline.mjs) stops the page; boot-entry.js checks again in case a
 * browser kept going.
 */
export function demoOpenedFromWeb(win = (typeof window !== 'undefined' ? window : undefined)) {
    try {
        return !!win && win.SKV_DEMO === 'file' && win.location.protocol !== 'file:';
    } catch (_) {
        return true;
    }
}

/** What the page shows instead of the app when demoOpenedFromWeb(). Static text only. */
export const WRONG_PLACE_HTML =
    '<head><meta charset="utf-8"><title>Open the demo file from your computer</title></head>' +
    '<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0b0d;color:#f0f0f0;font:16px/1.55 system-ui,-apple-system,sans-serif">' +
    '<div id="skv-demo-wrong-place" role="alert" style="max-width:620px;margin:24px;background:#151518;border:2px solid #f7931a;border-radius:12px;padding:28px 30px">' +
    '<h1 style="margin:0 0 14px;font-size:24px;color:#f7931a">Save this file, then open it from your computer</h1>' +
    '<p>The SafeKeepVault demo file runs only when it’s opened from your computer. ' +
    'This copy was opened from a web address, so it has stopped: a copy on a website could have been changed by whoever runs the site.</p>' +
    '<p>Download the demo file from <a style="color:#f7931a" href="https://safekeepbitcoin.com/download.html">safekeepbitcoin.com/download.html</a>, ' +
    'check it as the download page explains, then double-click the saved file to open it.</p>' +
    '</div></body>';

/**
 * Stops the page and shows WRONG_PLACE_HTML. window.stop() ends parsing, so
 * no later script in the file runs; the page is drawn once the parser has
 * finished closing the document.
 */
export function stopWrongPlace(win = window) {
    try { win.stop(); } catch (_) {}
    const show = () => { try { win.document.documentElement.innerHTML = WRONG_PLACE_HTML; } catch (_) {} };
    show();
    win.setTimeout(show, 0);
}

/** The demo file's first <head> script runs this (as text) before anything else. */
export const WRONG_PLACE_GUARD =
    'if(location.protocol!=="file:"){try{window.stop();}catch(e){}' +
    'var skvWrongPlace=' + JSON.stringify(WRONG_PLACE_HTML) + ';' +
    'setTimeout(function(){document.documentElement.innerHTML=skvWrongPlace;},0);' +
    'throw new Error("SafeKeep demo file: open it from your computer, not from a web address.");}';

// ---------------------------------------------------------------------------
//  On-screen parts (demo only)
// ---------------------------------------------------------------------------

const REAL_VAULT_URL = 'https://safekeepbitcoin.com/download.html';

/** A short message at the top of the page (for example after a download). */
export function notice(text) {
    try {
        let el = document.getElementById('skv-demo-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'skv-demo-toast';
            el.setAttribute('role', 'status');
            el.style.cssText =
                'position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483645;' +
                'max-width:min(560px,92vw);background:#111;color:#fff;border:2px solid #f7931a;' +
                'border-radius:8px;padding:12px 16px;font:600 14px/1.45 system-ui,-apple-system,sans-serif;' +
                'box-shadow:0 8px 28px rgba(0,0,0,.5);';
            document.body.appendChild(el);
        }
        el.textContent = text;
        el.style.display = 'block';
        clearTimeout(notice._t);
        notice._t = setTimeout(() => { el.style.display = 'none'; }, 6000);
    } catch (_) { /* cosmetic */ }
}

const STYLE =
    // Warning screen
    '#skv-demo-gate{position:fixed;inset:0;z-index:2147483647;background:#0b0b0d;color:#f0f0f0;' +
    'display:flex;align-items:center;justify-content:center;padding:24px;overflow:auto;' +
    'font:15px/1.55 system-ui,-apple-system,sans-serif}' +
    '#skv-demo-gate .skv-gate-card{max-width:640px;width:100%;background:#151518;border:2px solid #f7931a;' +
    'border-radius:12px;padding:28px 30px;box-shadow:0 12px 40px rgba(0,0,0,.6)}' +
    '#skv-demo-gate h1{margin:0 0 14px;font-size:22px;line-height:1.3;color:#fff}' +
    '#skv-demo-gate p{margin:0 0 12px}' +
    '#skv-demo-gate .skv-gate-wifi{background:#2a1a0a;border:1px solid #f7931a;border-radius:8px;padding:10px 14px;margin:14px 0}' +
    '#skv-demo-gate label{display:flex;gap:10px;align-items:flex-start;margin:18px 0 20px;font-weight:600;cursor:pointer}' +
    '#skv-demo-gate input[type=checkbox]{width:20px;height:20px;margin-top:2px;flex:none;accent-color:#f7931a}' +
    '#skv-demo-gate button{font:700 15px system-ui,-apple-system,sans-serif;background:#f7931a;color:#111;border:0;' +
    'border-radius:8px;padding:12px 26px;cursor:pointer}' +
    '#skv-demo-gate button:disabled{background:#4a4a4a;color:#9a9a9a;cursor:not-allowed}' +
    '#skv-demo-gate a{color:#f7931a}' +
    // Network banner
    '#skv-demo-net{position:fixed;left:0;right:0;bottom:0;z-index:2147483646;text-align:center;' +
    'font:600 13px/1.45 system-ui,-apple-system,sans-serif;padding:8px 14px;color:#fff;' +
    'box-shadow:0 -2px 10px rgba(0,0,0,.4)}' +
    '#skv-demo-net.is-online{background:#b3261e}#skv-demo-net.is-offline{background:#1f7a3a}' +
    '#skv-demo-net .skv-net-tag{display:inline-block;background:rgba(0,0,0,.28);font-weight:800;letter-spacing:.06em;' +
    'font-size:11px;padding:1px 7px;border-radius:4px;margin-right:8px;vertical-align:1px}' +
    '#skv-demo-net a{color:#fff;text-decoration:underline}' +
    'body{padding-bottom:56px !important}' +
    // Printouts
    '@media print{#skv-demo-net,#skv-demo-toast,#skv-demo-gate{display:none !important}' +
    'body::after{content:"Printed from the demo file";position:fixed;bottom:6mm;left:0;right:0;text-align:center;' +
    'font:700 11pt/1 sans-serif;color:rgba(200,0,0,.7);z-index:2147483647;pointer-events:none;' +
    '-webkit-print-color-adjust:exact;print-color-adjust:exact}}';

function renderNet(el, win) {
    const online = win.navigator.onLine !== false;
    const tag = '<span class="skv-net-tag">' + 'DEMO FILE' + '</span>';
    el.className = online ? 'is-online' : 'is-offline';
    el.innerHTML = online
        ? tag + 'This computer is online, so don’t use real funds. Turn off Wi-Fi and unplug any network cable: this page keeps working offline.'
        : tag + 'Offline';
}

/** The banner that says whether the browser is online. It can't be closed. */
export function installNetworkBanner(win = window) {
    const doc = win.document;
    let el = doc.getElementById('skv-demo-net');
    if (!el) {
        el = doc.createElement('div');
        el.id = 'skv-demo-net';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        doc.body.appendChild(el);
    }
    renderNet(el, win);
    const update = () => renderNet(el, win);
    win.addEventListener('online', update);
    win.addEventListener('offline', update);
    return el;
}

/**
 * The warning screen, on every visit, before anything else. Continue works
 * only after the box is checked. Nothing about it is remembered.
 */
export function installWarningGate(win = window) {
    const doc = win.document;
    const gate = doc.createElement('div');
    gate.id = 'skv-demo-gate';
    gate.setAttribute('role', 'dialog');
    gate.setAttribute('aria-modal', 'true');
    gate.setAttribute('aria-labelledby', 'skv-gate-title');
    gate.innerHTML =
        '<div class="skv-gate-card">' +
        '<h1 id="skv-gate-title">Before you start: this is the demo file</h1>' +
        '<p>This is the full app, fully working: you can create or restore seeds, sign transactions and use every tool.</p>' +
        '<p>But it’s running from this computer, not from a USB flash drive. SafeKeepVault is meant to run from its USB flash drive, ' +
        'on a computer with the network turned off, so the same advice applies here: this computer may be online, so ' +
        '<strong>don’t use it for real funds</strong>. Anything you type here is your responsibility.</p>' +
        '<p class="skv-gate-wifi"><strong>Take this computer offline now:</strong> turn off Wi-Fi and unplug any network cable. This page keeps working offline, and the banner at the bottom shows whether you’re online.</p>' +
        '<p>Nothing is kept: closing this tab erases everything. To continue later, make an Encrypted Backup (it’s downloaded) and restore it next time.</p>' +
        '<label><input type="checkbox" id="skv-gate-ok"> I understand this is not the offline vault and I won’t use it for real funds.</label>' +
        '<button type="button" id="skv-gate-continue" disabled>Continue</button>' +
        '<p style="margin:16px 0 0;font-size:13px;color:#a8a8a8">For real funds, use the <a href="' + REAL_VAULT_URL + '" target="_blank" rel="noopener">offline vault on a USB flash drive</a>.</p>' +
        '</div>';
    // Everything else on the page is out of reach (keyboard and screen
    // readers too) until Continue.
    const others = Array.from(doc.body.children);
    others.forEach((n) => { try { n.inert = true; } catch (_) {} });
    doc.body.appendChild(gate);
    const box = gate.querySelector('#skv-gate-ok');
    const btn = gate.querySelector('#skv-gate-continue');
    box.addEventListener('change', () => { btn.disabled = !box.checked; });
    btn.addEventListener('click', () => {
        if (!box.checked) return;
        others.forEach((n) => { try { n.inert = false; } catch (_) {} });
        gate.remove();
    });
    try { box.focus(); } catch (_) {}
    return gate;
}

export function installDemoUi(win = window) {
    const doc = win.document;
    const css = doc.createElement('style');
    css.id = 'skv-demo-style';
    css.textContent = STYLE;
    doc.head.appendChild(css);
    installNetworkBanner(win);
    installWarningGate(win);
    // The welcome line says keys stay on the flash drive, offline: not here.
    const welcome = doc.querySelector('.welcome-message p');
    if (welcome && /never touch the internet/.test(welcome.textContent)) {
        welcome.textContent = 'This is the demo file' +
            ': everything stays in this browser tab, and nothing is kept when you close it. ' +
            'Create a new wallet, or bring back one you already have, but not for real funds.';
    }
    doc.title = 'DEMO · ' + doc.title;
}
