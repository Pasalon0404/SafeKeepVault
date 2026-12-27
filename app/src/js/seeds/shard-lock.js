// =============================================
// SHARD LOCK — the Mandatory Fire Drill gate
// =============================================
// Shared by Seed XOR ('xor') and Shamir Backup ('s39'). Engaged the moment
// a tool makes shares; released once every share is checked and the typed
// shares rebuild the seed (_xorVerifyTyped / _s39VerifyTyped). While
// engaged, leaving the tool, Cancel or a reset first shows the "leave
// without checking?" warning (_shardSoftIntercept). "Leave Anyway"
// discards that tool's shares.

var _SHARD_TOOLS = {
    xor: { state: function() { return xor_state; }, screen: 'state-seedxor', host: 'xor-flow',
           clear: function() { xor_clearAll(); }, cancel: function() { xor_cancel(); } },
    s39: { state: function() { return s39_state; }, screen: 'state-slip39', host: 's39-flow',
           clear: function() { s39_clearAll(); }, cancel: function() { s39_cancel(); } }
};

// The tool whose shares aren't all checked yet: 'xor', 's39' or null.
function _shardLockedTool() {
    for (var t in _SHARD_TOOLS) {
        var st = _SHARD_TOOLS[t].state();
        if (st && st.locked) return t;
    }
    return null;
}

// The screen the locked tool lives on (leaving it shows the warning).
function _shardLockedScreen() {
    var t = _shardLockedTool();
    return t ? _SHARD_TOOLS[t].screen : null;
}

function _shardLockEngage(tool) {
    _SHARD_TOOLS[tool || 'xor'].state().locked = true;
    // Disable the Reset Tool button
    _shardLockUpdateUI(true);
    console.log('[SHARD-LOCK] Engaged until every share is checked.');
}

// Releases `tool`'s lock, or every lock when no tool is given.
function _shardLockRelease(tool) {
    if (tool) _SHARD_TOOLS[tool].state().locked = false;
    else for (var t in _SHARD_TOOLS) { var st = _SHARD_TOOLS[t].state(); if (st) st.locked = false; }
    _shardLockUpdateUI(false);
    console.log('[SHARD-LOCK] Released.');
}

function isShardLocked() { return !!_shardLockedTool(); }

function _shardLockUpdateUI(locked) {
    // Nothing on screen changes: the lock only adds the warning
    // (_shardSoftIntercept) when leaving.
}

// ---------------------------------------------------------------
// SHARD SOFT INTERCEPT — replaces the old hard navigation block.
// ---------------------------------------------------------------
// When the user has unverified shares and tries to leave the Shard
// or reset the tool, we present a warning modal. They can:
//   (a) Cancel → return to verification (modal closes, no action)
//   (b) Leave Anyway → release the lock and re-run the original
//                      action with _shardWarningBypass=true
//
// The pending action is stored on _pendingShardAction. We expose a
// single entry point, _shardSoftIntercept, that showState() and
// xor_clearAll() call BEFORE running their own logic. It returns
// true if the caller should abort (modal shown), false if the
// caller should proceed (no lock, or user has already clicked
// Leave Anyway).
// ---------------------------------------------------------------
var _pendingShardAction = null;
var _shardWarningBypass = false;

function _shardSoftIntercept(action) {
    if (_shardWarningBypass) { return false; }        // user already confirmed leaving
    if (!isShardLocked()) { return false; }           // no drill outstanding
    _pendingShardAction = action || null;
    var modal = document.getElementById('shard-leave-warning-modal');
    if (modal) modal.classList.add('visible');
    return true;
}

function _shardWarnCancel() {
    var modal = document.getElementById('shard-leave-warning-modal');
    if (modal) modal.classList.remove('visible');
    _pendingShardAction = null;
    // Bring the share screens back into view.
    try {
        var t = _shardLockedTool();
        var sec = t ? document.getElementById(_SHARD_TOOLS[t].host) : null;
        if (sec && sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) { /* non-fatal */ }
}

function _shardWarnLeaveAnyway() {
    var modal = document.getElementById('shard-leave-warning-modal');
    if (modal) modal.classList.remove('visible');
    var action = _pendingShardAction;
    _pendingShardAction = null;
    var tool = _SHARD_TOOLS[_shardLockedTool() || 'xor'];
    // Release the lock entirely — the user accepted the risk of an
    // unverified backup and we don't want to nag them again this
    // session for this particular share set.
    try { _shardLockRelease(); } catch (e) { /* non-fatal */ }
    // Replay the original action with the bypass flag set so the
    // intercept lets it through this one call. (Belt-and-braces —
    // the lock is now released so isShardLocked() is already false,
    // but the flag keeps the code resilient to re-entrancy.)
    _shardWarningBypass = true;
    try {
        if (action && action.kind === 'nav' && action.stateId) {
            // Unchecked shares are not kept: leaving discards them.
            tool.clear();
            showState(action.stateId);
        } else if (action && action.kind === 'clear') {
            tool.clear();
        } else if (action && action.kind === 'cancel') {
            tool.cancel();
        }
    } finally {
        _shardWarningBypass = false;
    }
}


