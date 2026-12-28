#!/bin/bash
# safekeep-boot.sh — Master boot wrapper for SafeKeep OS.
#
# Ensures the encrypted vault is set up and unlocked BEFORE
# Chromium ever launches, so boot.html can read master-seed.json.
#
# Boot sequence:
#   1. If vault already mounted (Chromium relaunch) → launch browser
#   2. Mount data partition, check for .setup_complete state marker
#   3. If marker MISSING (first boot):
#      → run setup-vault (passphrase + vault creation)
#      → user picks "Continue now": setup-vault exits 0, go to step 4
#      → user picks "Shut down": machine powers off, never reaches step 4
#   4. Run unlock-vault (passphrase prompt → decrypt → mount)
#   5. Launch Chromium with boot.html
#
# Called from: /etc/xdg/openbox/autostart

# NOTE: We intentionally do NOT use `set -e`. Child scripts (unlock-vault,
# setup-vault) return non-zero on user cancellation and wrong passwords,
# which are normal flow — not fatal errors. We handle every exit path
# explicitly with if/then checks.
set -uo pipefail

# ----------------------------------------------------------------------------
# GTK UI SCALING — double zenity dialog size for readability on HiDPI and
# small-screen laptops. GDK_SCALE is an integer widget-scale factor that
# uniformly doubles every GTK element (text, radio buttons, padding, window
# chrome, window bounds). GDK_DPI_SCALE is pinned to 1.0 to prevent compounding:
# if left unset the user's environment might supply a font-DPI scale that
# would multiply on top of GDK_SCALE's widget scale, producing over-large
# text inside normally-sized buttons. Applied only to zenity/GTK — Chromium
# honors its own --force-device-scale-factor flag and is unaffected. These
# exports are inherited by unlock-vault and setup-vault when invoked below,
# so dialogs stay uniformly 2x across the entire boot chain.
# ----------------------------------------------------------------------------
export GDK_SCALE=2
export GDK_DPI_SCALE=1.0

# Log startup for debugging (output captured by autostart redirect to
# /tmp/safekeep-boot.log). This is the ONLY diagnostic trace available
# if the script fails — it runs backgrounded with no controlling terminal.
echo ""
echo "========================================"
echo "safekeep-boot started at $(date)"
echo "PID=$$  DISPLAY=${DISPLAY:-unset}  USER=$(whoami)"
echo "========================================"
echo ""

# ----------------------------------------------------------------------------
# STARTUP TIMING — how long each stage of starting SafeKeep takes.
# sk_mark notes the seconds since the kernel started (/proc/uptime) at a
# step; sk_timing_report (run once per boot, after Chromium starts) adds
# systemd's own timings, the squashfs compression and the boot flash
# drive's USB speed, and writes it all to this log. If the Transfer Drive
# has a folder named "SafeKeep-Timing" (made by the user on another
# computer), a copy goes there too, to read on a Mac or PC. Nothing in it
# is secret: times, service names, the drive's USB speed and model.
# Times count from the kernel's start, so the firmware and GRUB's menu
# aren't included: a stopwatch from choosing the flash drive to the unlock
# prompt, minus the "unlock prompt about to show" time, gives those.
# ----------------------------------------------------------------------------
SK_TIMING="/tmp/safekeep-timing.txt"
sk_mark() {
    printf '%-34s %8s s\n' "$1" "$(cut -d' ' -f1 /proc/uptime 2>/dev/null)" >> "$SK_TIMING" 2>/dev/null || true
}
sk_timing_report() {
    [ -e /tmp/safekeep-timing.done ] && return 0
    : > /tmp/safekeep-timing.done
    sleep 20
    local media sq comp disk d speed product out
    media=$(sed -n 's/.*live-media-path=\([^ ]*\).*/\1/p' /proc/cmdline)
    sq="/cdrom/${media:-casper}/filesystem.squashfs"
    case "$(od -An -tu2 -j20 -N2 "$sq" 2>/dev/null | tr -d ' ')" in
        1) comp=gzip ;; 2) comp=lzma ;; 3) comp=lzo ;; 4) comp=xz ;; 5) comp=lz4 ;; 6) comp=zstd ;; *) comp=unknown ;;
    esac
    disk=$(lsblk -no PKNAME "$(findmnt -no SOURCE /cdrom 2>/dev/null)" 2>/dev/null | head -1)
    d=$(readlink -f "/sys/block/$disk/device" 2>/dev/null)
    while [ -n "$d" ] && [ "$d" != / ]; do
        if [ -f "$d/speed" ]; then
            speed="$(cat "$d/speed") Mbit/s"
            product="$(cat "$d/manufacturer" 2>/dev/null) $(cat "$d/product" 2>/dev/null)"
            break
        fi
        d=$(dirname "$d")
    done
    out="/tmp/safekeep-startup-times.txt"
    {
        echo "SafeKeep startup times, $(date -u +%Y-%m-%dT%H:%M:%SZ)"
        echo "Build: $(grep -ao 'v[0-9]*\.[0-9]* · build [0-9]* · [0-9a-f]*' /opt/safekeep/boot.html 2>/dev/null | head -1)"
        echo "System image: $sq ($comp)"
        echo "Boot flash drive: ${product:-unknown}, connected at ${speed:-unknown speed}"
        echo "  (480 = USB 2, 5000 = USB 3 / 3.1 Gen 1 / 3.2 Gen 1, 10000 = USB 3.1 Gen 2 / 3.2 Gen 2)"
        echo ""
        echo "Seconds since the kernel started:"
        cat "$SK_TIMING" 2>/dev/null
        echo ""
        echo "== systemd-analyze =="
        systemd-analyze --no-pager 2>&1 | head -5
        echo ""
        echo "== slowest startup units (systemd-analyze blame) =="
        systemd-analyze blame --no-pager 2>&1 | grep -v ' dev-' | head -25
        echo ""
        echo "== what safekeep-session waited for (critical-chain) =="
        systemd-analyze critical-chain --no-pager safekeep-session.service 2>&1 | head -30
    } > "$out" 2>&1
    echo "---- startup times ----"
    cat "$out"
    echo "-----------------------"
    if [ -n "${TRANSFER_MOUNT:-}" ] && [ -d "$TRANSFER_MOUNT/SafeKeep-Timing" ] && [ ! -L "$TRANSFER_MOUNT/SafeKeep-Timing" ]; then
        cp "$out" "$TRANSFER_MOUNT/SafeKeep-Timing/startup-$(date -u +%Y%m%d-%H%M%S).txt" 2>/dev/null && sync
    fi
}
sk_mark "safekeep-boot started"

# ------------------------------------------------------------------
# tty1 LOGO — "SAFEKEEP / VAULT" in ANSI Shadow blocks, two-tone
# ------------------------------------------------------------------
# skb_logo prints the logo to stdout; callers redirect it to /dev/tty1.
# Used by the boot splash below and the "Session ended" screen in
# launch_browser. The early-boot splash (/etc/safekeep-splash.txt,
# written by chroot-setup.sh) carries the same art.
#
# Characters: only █ and the double-line box set (═ ║ ╔ ╗ ╚ ╝) plus ─.
# All are in CP437, so even the kernel's built-in VGA font draws them.
#
# Colours: the █ blocks are palette colour 3, which the OSC P escape
# below redefines as Bitcoin orange (#F7931A) on the Linux console;
# the box-drawing "shadow" is dark grey (90). A console that ignores the
# palette escape just shows its usual colour 3 (dark orange).
# On the Linux console 90 (dark grey) also turns on bold, and bold turns
# colour 3 into bright yellow, so every other colour starts with 22
# (normal intensity): 22;33 orange, 22;37 light grey.
#
# STRICT single-quoted heredoc: no expansion of the art. Every line is
# ended with an explicit \r\n so a raw tty with `onlcr` off doesn't
# produce the "staircase" effect. Every row is ≤80 columns.
# ------------------------------------------------------------------
skb_logo() {
    local _skb_line _skb_orange=$'\033[22;33m' _skb_shadow=$'\033[90m'
    printf '\033]P3F7931A'
    printf '\r\n\r\n'
    while IFS= read -r _skb_line; do
        _skb_line=${_skb_line//█/$_skb_orange█$_skb_shadow}
        printf '%s%s\033[0m\r\n' "$_skb_shadow" "$_skb_line"
    done << 'SKB_LOGO_EOF'
        ███████╗ █████╗ ███████╗███████╗██╗  ██╗███████╗███████╗██████╗
        ██╔════╝██╔══██╗██╔════╝██╔════╝██║ ██╔╝██╔════╝██╔════╝██╔══██╗
        ███████╗███████║█████╗  █████╗  █████╔╝ █████╗  █████╗  ██████╔╝
        ╚════██║██╔══██║██╔══╝  ██╔══╝  ██╔═██╗ ██╔══╝  ██╔══╝  ██╔═══╝
        ███████║██║  ██║██║     ███████╗██║  ██╗███████╗███████╗██║
        ╚══════╝╚═╝  ╚═╝╚═╝     ╚══════╝╚═╝  ╚═╝╚══════╝╚══════╝╚═╝
                  ██╗   ██╗ █████╗ ██╗   ██╗██╗     ████████╗
                  ██║   ██║██╔══██╗██║   ██║██║     ╚══██╔══╝
                  ██║   ██║███████║██║   ██║██║        ██║
                  ╚██╗ ██╔╝██╔══██║██║   ██║██║        ██║
                   ╚████╔╝ ██║  ██║╚██████╔╝███████╗   ██║
                    ╚═══╝  ╚═╝  ╚═╝ ╚═════╝ ╚══════╝   ╚═╝
SKB_LOGO_EOF
}

# skb_tagline TEXT — centred light-grey text between dark-grey rules.
skb_tagline() {
    local _skb_rule='────────────'
    local _skb_text="  $1  "
    # 12-column rules on each side; counted by hand because ${#…} counts
    # bytes, not columns, outside a UTF-8 locale (─ is 3 bytes).
    local _skb_w=$(( 12 * 2 + ${#_skb_text} ))
    local _skb_pad=$(( (80 - _skb_w) / 2 ))
    if [ "$_skb_pad" -lt 0 ]; then _skb_pad=0; fi
    printf '%*s\033[90m%s\033[22;37m%s\033[90m%s\033[0m\r\n' "$_skb_pad" '' "$_skb_rule" "$_skb_text" "$_skb_rule"
}

# tty1 BOOT SPLASH — shown while the boot script runs
# (AMNESIA → INTEGRITY → vault unlock → Chromium).
if [ -w /dev/tty1 ]; then
    {
        # ANSI reset + clear screen + cursor home. Does not depend on
        # TERM being set, unlike `clear`.
        printf '\033[2J\033[H\r'
        skb_logo
        printf '\r\n'
        skb_tagline "don't trust, verify."
        printf '\r\n'
    } > /dev/tty1 2>/dev/null || true
fi

# ------------------------------------------------------------------
# ABSOLUTE AMNESIA — runtime swap disablement and attestation
# ------------------------------------------------------------------
# Even though GRUB passes `noswap` and sysctl sets vm.swappiness=0,
# we still call `swapoff -a` unconditionally at boot entry as a
# runtime belt-and-braces. This handles the pathological case where
# a swap device is activated after kernel boot (e.g. via udev rule
# or a user action) — by the time Chromium launches, we've
# guaranteed zero active swap devices for the signing session.
#
# The resulting state is then written to /run/safekeep-amnesia.json
# (tmpfs, RAM-only) so boot.html can fetch it and render the
# "RAM-only mode verified" badge on the welcome screen. /run is
# tmpfs on every modern systemd distro, so this file never touches
# a physical disk.
# ------------------------------------------------------------------
echo "[TEMP SESSION] Disabling all swap devices..."
swapoff -a 2>&1 || echo "[TEMP SESSION] swapoff -a returned non-zero (may already be disabled)"

SWAP_COUNT="$(swapon --show --noheadings 2>/dev/null | wc -l || echo 0)"
SWAP_COUNT="${SWAP_COUNT//[[:space:]]/}"
: "${SWAP_COUNT:=0}"

if [ "${SWAP_COUNT}" = "0" ]; then
    AMNESIA_STATUS="ok"
    AMNESIA_MSG="RAM-only mode verified: 0 swap devices active"
else
    AMNESIA_STATUS="fail"
    AMNESIA_MSG="WARNING: ${SWAP_COUNT} swap device(s) still active — RAM-only guarantee is broken"
fi

echo "[TEMP SESSION] ${AMNESIA_MSG}"

# Print the attestation to tty1 (the splash TTY) so the user sees it
# at boot time even before Chromium launches. Fails silently if tty1
# is unavailable (e.g. running under a nested X session for testing).
{
    echo ""
    echo "    ${AMNESIA_MSG}"
    echo ""
} > /dev/tty1 2>/dev/null || true

# Write the status file for boot.html to fetch. /run is tmpfs by
# default on every modern systemd distro, so this never hits disk.
mkdir -p /run 2>/dev/null || true
cat > /run/safekeep-amnesia.json 2>/dev/null << AMNEOF || true
{
  "status": "${AMNESIA_STATUS}",
  "swapCount": ${SWAP_COUNT},
  "message": "${AMNESIA_MSG}",
  "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
AMNEOF

# ------------------------------------------------------------------
# FIRST-BOOT INTEGRITY ATTESTATION — Item 5
# ------------------------------------------------------------------
# Re-computes the SHA-256 hash of /opt/safekeep/boot.html (the only
# file Chromium ever loads) and compares it against the expected
# hash baked into /opt/safekeep/manifest.json at build time.
#
# The comparison result is written to /run/safekeep-integrity.json
# (tmpfs, RAM-only) so boot.html can fetch it and render a pass/fail
# attestation badge alongside the Amnesia badge. On failure, the UI
# shows a red banner spanning the top of the screen and disables
# tool navigation.
#
# NOTE: This is a tamper-evidence signal, not a tamper-prevention
# one — a root-level attacker on the live USB can rewrite both
# boot.html and manifest.json. The real defenses are: (1) the
# read-only squashfs partition layout, and (2) the GRUB verified-
# boot chain in build.sh. This check catches accidental corruption,
# incomplete flash operations, and mismatched in-place edits.
# ------------------------------------------------------------------
BOOT_HTML="/opt/safekeep/boot.html"
MANIFEST="/opt/safekeep/manifest.json"
INTEGRITY_STATUS="unknown"
INTEGRITY_MSG="Integrity check did not run"
EXPECTED_HASH=""
LIVE_HASH=""

echo "[INTEGRITY] Verifying $BOOT_HTML against $MANIFEST..."

if [ ! -f "$BOOT_HTML" ]; then
    INTEGRITY_STATUS="fail"
    INTEGRITY_MSG="boot.html missing at $BOOT_HTML"
elif [ ! -f "$MANIFEST" ]; then
    INTEGRITY_STATUS="fail"
    INTEGRITY_MSG="manifest.json missing at $MANIFEST"
else
    # Extract the expected hash from manifest.json. We use grep/sed
    # instead of jq because jq isn't guaranteed to be on the minimal
    # live image, but the manifest format is stable (see build-offline.mjs).
    EXPECTED_HASH="$(
        grep -A2 '"boot.html"' "$MANIFEST" 2>/dev/null \
        | grep -oE '"sha256"[[:space:]]*:[[:space:]]*"[a-f0-9]+"' \
        | head -n1 \
        | sed -E 's/.*"([a-f0-9]+)".*/\1/'
    )"

    if [ -z "$EXPECTED_HASH" ]; then
        INTEGRITY_STATUS="fail"
        INTEGRITY_MSG="manifest.json did not contain sha256 for boot.html"
    else
        LIVE_HASH="$(sha256sum "$BOOT_HTML" 2>/dev/null | awk '{print $1}')"
        if [ -z "$LIVE_HASH" ]; then
            INTEGRITY_STATUS="fail"
            INTEGRITY_MSG="Failed to compute live sha256 of boot.html"
        elif [ "$LIVE_HASH" = "$EXPECTED_HASH" ]; then
            INTEGRITY_STATUS="ok"
            INTEGRITY_MSG="boot.html matches manifest (sha256: ${EXPECTED_HASH:0:12}…)"
        else
            INTEGRITY_STATUS="fail"
            INTEGRITY_MSG="HASH MISMATCH — expected ${EXPECTED_HASH:0:12}… got ${LIVE_HASH:0:12}…"
        fi
    fi
fi

echo "[INTEGRITY] ${INTEGRITY_MSG}"

# Echo to tty1 so the user sees the result at the splash screen
{
    echo ""
    echo "    INTEGRITY: ${INTEGRITY_MSG}"
    echo ""
} > /dev/tty1 2>/dev/null || true

# PASSED flag is a real JSON boolean so the front-end can trust it.
if [ "$INTEGRITY_STATUS" = "ok" ]; then
    PASSED_FLAG="true"
else
    PASSED_FLAG="false"
fi

# First-12 convenience for the UI pill so it never has to slice strings.
# Also emit the full hash so the UI can render "first8…last8" format.
HASH_PREFIX="${EXPECTED_HASH:0:12}"
HASH_FULL="${EXPECTED_HASH}"

cat > /run/safekeep-integrity.json 2>/dev/null << INTEOF || true
{
  "passed": ${PASSED_FLAG},
  "status": "${INTEGRITY_STATUS}",
  "message": "${INTEGRITY_MSG}",
  "expectedPrefix": "${HASH_PREFIX}",
  "expectedHash": "${HASH_FULL}",
  "algorithm": "sha256",
  "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
INTEOF

# ---- NETWORK WATCHDOG ----
# The OS has no network drivers, no network services and a drop-everything
# firewall, so no network interface other than loopback ("lo") should ever
# exist. This checks every 3 seconds. If one appears it is switched off at
# once, and NETWORK_ALERT.json is written to the signal dir so the app shows
# a red warning. It also warns if the firewall rules are not loaded.
# One instance per boot (the session script can restart; the watchdog stays).
NETWATCH_PIDFILE="/run/safekeep-netwatch.pid"
if ! { [ -f "$NETWATCH_PIDFILE" ] && kill -0 "$(cat "$NETWATCH_PIDFILE" 2>/dev/null)" 2>/dev/null; }; then
    (
        NET_SIGNAL_DIR="/tmp/safekeep-signals"
        NET_ALERT="$NET_SIGNAL_DIR/NETWORK_ALERT.json"
        while true; do
            mkdir -p "$NET_SIGNAL_DIR" 2>/dev/null && chmod 1777 "$NET_SIGNAL_DIR" 2>/dev/null
            IFACES=""
            for IF_PATH in /sys/class/net/*; do
                [ -e "$IF_PATH" ] || continue
                IF_NAME=$(basename "$IF_PATH" | tr -cd 'A-Za-z0-9_.@-')
                [ "$IF_NAME" = "lo" ] && continue
                command -v ip >/dev/null 2>&1 && ip link set dev "$IF_NAME" down 2>/dev/null
                IFACES="$IFACES${IFACES:+,}\"$IF_NAME\""
            done
            FIREWALL_OK=true
            if command -v nft >/dev/null 2>&1; then
                nft list table inet safekeep >/dev/null 2>&1 || FIREWALL_OK=false
            fi
            if [ -n "$IFACES" ] || [ "$FIREWALL_OK" = "false" ]; then
                printf '{"interfaces":[%s],"firewall":%s,"time":"%s"}\n' \
                    "$IFACES" "$FIREWALL_OK" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$NET_ALERT.tmp" \
                    && mv -f "$NET_ALERT.tmp" "$NET_ALERT"
                STATE="$IFACES/$FIREWALL_OK"
                [ "$STATE" != "${LAST_STATE:-}" ] && echo "NETWORK WATCHDOG: interfaces [$IFACES] switched off; firewall loaded: $FIREWALL_OK"
                LAST_STATE="$STATE"
            else
                LAST_STATE=""
                rm -f "$NET_ALERT" 2>/dev/null
            fi
            sleep 3
        done
    ) &
    echo $! > "$NETWATCH_PIDFILE"
    echo "Network watchdog started (PID $!)"
fi

DATA_LABEL="safekeep-data"
DATA_MOUNT="/mnt/safekeep-data"
VAULT_FILE=".vault.luks"
VAULT_MOUNT="/media/.safekeep-vault"
MAPPER_NAME="vault"
SEED_DIR="$VAULT_MOUNT/seeds"
SETUP_MARKER=".setup_complete"

# ---- EPHEMERAL MODE FLAG ----
# Set to 1 when unlock-vault exits 3 (user chose "Boot Ephemeral (RAM Only)"
# at the zenity passphrase prompt). When EPHEMERAL_MODE=1:
#   - The final "vault MUST be mounted" safety check is skipped.
#   - launch_browser() skips all vault-dependent setup (seeds dir creation,
#     sentinel write, wipe watcher daemon) and the Chromium URL is
#     appended with #ephemeral=true (HASH FRAGMENT, not query string —
#     Chromium treats ?foo=bar on file:/// URIs as part of the filename
#     and crashes with ERR_FILE_NOT_FOUND) so boot.html drops straight
#     into startEphemeralSession() instead of showing the lock overlay.
EPHEMERAL_MODE=0

# Chromium flags (passed as argument or use defaults)
SCALE_FACTOR="${SAFEKEEP_SCALE_FACTOR:-2}"
CHROMIUM_BASE_URL="file:///opt/safekeep/boot.html"

# Preferred mount point for the Transfer partition (used by initial mount)
TRANSFER_PREFERRED="/media/safekeep-transfer"

# -------------------------------------------------------------------
# DYNAMIC USB TRANSFER DRIVE DETECTION
# -------------------------------------------------------------------
# The exFAT Transfer partition may be mounted at different paths depending
# on the Linux environment:
#   - Our explicit mount:    /media/safekeep-transfer  (blkid -L "TRANSFER")
#   - Auto-mounter (udisks): /media/$USER/TRANSFER
#   - Manual mount:          /mnt/TRANSFER or similar
#
# This helper resolves the ACTUAL mount point at call time, using a
# multi-strategy fallback chain. Watchers call this before every write
# so they always target the real hardware — never a stale or empty path.
#
# Returns: prints the mount point path to stdout, or empty string if
#          no transfer drive is detected.
# Usage:  USB_DIR=$(find_transfer_drive)
#         [ -z "$USB_DIR" ] && echo "No drive" && exit 1
#
find_transfer_drive() {
    # Strategy 1: Check our preferred explicit mount point
    if mountpoint -q "$TRANSFER_PREFERRED" 2>/dev/null; then
        echo "$TRANSFER_PREFERRED"
        return 0
    fi

    # Strategy 2: Find by filesystem label "TRANSFER" via lsblk
    # lsblk -o LABEL,MOUNTPOINT -nr lists all block devices with their
    # labels and mount points. We look for our label specifically.
    local LABEL_MOUNT
    LABEL_MOUNT=$(lsblk -o LABEL,MOUNTPOINT -nr 2>/dev/null | awk '$1=="TRANSFER" && $2!="" {print $2; exit}')
    if [ -n "$LABEL_MOUNT" ] && mountpoint -q "$LABEL_MOUNT" 2>/dev/null; then
        echo "$LABEL_MOUNT"
        return 0
    fi

    # Strategy 3: Find any mounted removable drive (RM=1 in lsblk)
    # This catches USB drives auto-mounted by udisks/gvfs to dynamic paths.
    # Excludes the boot drive partitions (our own LUKS vault, data, EFI).
    local RM_MOUNT
    RM_MOUNT=$(lsblk -o RM,MOUNTPOINT,FSTYPE -nr 2>/dev/null | awk '
        $1==1 && $2!="" && $3!="crypto_LUKS" && $3!="ext4" && $3!="vfat" {
            print $2; exit
        }
    ')
    if [ -n "$RM_MOUNT" ] && mountpoint -q "$RM_MOUNT" 2>/dev/null; then
        echo "$RM_MOUNT"
        return 0
    fi

    # Strategy 4: Broadest removable scan — any RM=1 with a mount point,
    # excluding known internal mounts
    RM_MOUNT=$(lsblk -o RM,MOUNTPOINT -nr 2>/dev/null | awk '
        $1==1 && $2!="" && $2!="/" && $2!="/boot" && $2!="/boot/efi" {
            # Skip our own vault and data mounts
            if ($2 ~ /safekeep-vault/ || $2 ~ /safekeep-data/) next
            print $2; exit
        }
    ')
    if [ -n "$RM_MOUNT" ] && mountpoint -q "$RM_MOUNT" 2>/dev/null; then
        echo "$RM_MOUNT"
        return 0
    fi

    # No transfer drive found
    echo ""
    return 1
}

# -------------------------------------------------------------------
# STEP 1: CHECK VAULT STATE
# -------------------------------------------------------------------

# Sound setup: unmute speakers and pick the default output before Chromium
# starts. SafeKeep has no sound server; Chromium talks to ALSA directly, and
# a fresh Linux boot leaves most cards muted. Prefers a USB sound device that
# is present at boot (e.g. the 2016 MacBook Pro, whose built-in audio has no
# stock Linux driver), otherwise the first non-HDMI output (built-in
# speakers). Writes /etc/asound.conf. Report: /tmp/safekeep-audio.log.
safekeep_audio_setup() {
    local log=/tmp/safekeep-audio.log
    command -v amixer >/dev/null 2>&1 || { echo "Audio Setup: amixer not installed" >> "$log"; return 0; }
    local c n ctl line pick="" pickdev=0
    for c in /proc/asound/card[0-9]*; do
        [ -d "$c" ] || continue
        n="${c##*/card}"
        for ctl in Master PCM Speaker Headphone Front Surround Center LFE "Bass Speaker"; do
            amixer -q -c "$n" sset "$ctl" 80% unmute >/dev/null 2>&1 || true
        done
        if [ -z "$pick" ] && [ -e "$c/usbid" ]; then pick="$n"; fi
    done
    if [ -z "$pick" ]; then
        line=$(aplay -l 2>/dev/null | grep '^card ' | grep -v -i -E 'hdmi|displayport' | head -n 1 || true)
        if [ -n "$line" ]; then
            pick=$(echo "$line" | sed -E 's/^card ([0-9]+):.*/\1/')
            pickdev=$(echo "$line" | sed -E 's/.*device ([0-9]+):.*/\1/')
        fi
    fi
    if [ -n "$pick" ]; then
        printf 'defaults.pcm.card %s\ndefaults.pcm.device %s\ndefaults.ctl.card %s\n' "$pick" "$pickdev" "$pick" > /etc/asound.conf
        echo "Audio Setup: default output card $pick device $pickdev" >> "$log"
    else
        echo "Audio Setup: no speaker or USB sound device found" >> "$log"
    fi
    aplay -l >> "$log" 2>&1 || true
}

# Helper: launch Chromium and exit
launch_browser() {
    echo "Vault ready. Launching SafeKeep..."
    safekeep_audio_setup || true

    # ==================================================================
    #  ENTROPY GATE — refuse to hand off to Chromium until the kernel
    #  CSPRNG reports at least 256 bits of entropy available.
    # ------------------------------------------------------------------
    #  Fresh live-USB boots often start with a starved entropy pool,
    #  especially on hardware without RDRAND or early jitter entropy.
    #  Chromium's window.crypto.getRandomValues() pulls from the same
    #  kernel pool that feeds /dev/random, so a starved pool at boot
    #  means a weak seed if the user hits "Generate" immediately.
    #
    #  We spin in a tight loop reading /proc/sys/kernel/random/entropy_avail.
    #  The first time we see it below the threshold we print a prominent
    #  "mash the keyboard" prompt to tty1; subsequent iterations update
    #  a single-line counter so the user sees progress. Once the pool
    #  reaches 256, we break out and proceed with the vault mount.
    # ==================================================================
    ENTROPY_REQUIRED=256
    ENTROPY_PROMPT_SHOWN=0
    while :; do
        ENTROPY_AVAIL="$(cat /proc/sys/kernel/random/entropy_avail 2>/dev/null || echo 0)"
        # Strip any stray whitespace and default to 0 if empty
        ENTROPY_AVAIL="${ENTROPY_AVAIL//[[:space:]]/}"
        : "${ENTROPY_AVAIL:=0}"

        if [ "${ENTROPY_AVAIL}" -ge "${ENTROPY_REQUIRED}" ] 2>/dev/null; then
            break
        fi

        if [ "${ENTROPY_PROMPT_SHOWN}" = "0" ]; then
            {
                echo ""
                echo "    ================================================================"
                echo "    ENTROPY POOL LOW  (${ENTROPY_AVAIL} / ${ENTROPY_REQUIRED} bits)"
                echo ""
                echo "    Please mash the keyboard or wiggle the mouse to generate"
                echo "    randomness. SafeKeep will launch automatically once the"
                echo "    kernel has collected enough entropy for safe seed"
                echo "    generation."
                echo "    ================================================================"
                echo ""
            } > /dev/tty1 2>/dev/null || true
            ENTROPY_PROMPT_SHOWN=1
        else
            printf "    Entropy: %s / %s bits          \r" \
                "${ENTROPY_AVAIL}" "${ENTROPY_REQUIRED}" > /dev/tty1 2>/dev/null || true
        fi

        sleep 1
    done

    if [ "${ENTROPY_PROMPT_SHOWN}" = "1" ]; then
        {
            echo ""
            echo "    Kernel CSPRNG ready: ${ENTROPY_AVAIL} bits available."
            echo ""
        } > /dev/tty1 2>/dev/null || true
    fi
    echo "[ENTROPY] Kernel CSPRNG ready: ${ENTROPY_AVAIL} bits available."

    # ── Ensure the DATA partition is mounted ──
    # The unlock flow (line ~1084) unmounts $DATA_MOUNT before calling
    # unlock-vault. We MUST re-mount it here because the Wipe Watcher
    # daemon needs to write the .wipe_pending flag to the PERSISTENT ext4
    # partition — not the casper tmpfs overlay. Without this, the flag is
    # written to RAM and lost on reboot, causing Phase 2 (LUKS header
    # destruction) to never fire.
    if ! mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
        DATA_PART_DEV=$(blkid -L "$DATA_LABEL" 2>/dev/null || true)
        if [ -n "$DATA_PART_DEV" ]; then
            sudo mkdir -p "$DATA_MOUNT"
            sudo mount "$DATA_PART_DEV" "$DATA_MOUNT"
            echo "Data partition re-mounted at $DATA_MOUNT (required for wipe watcher)"
        else
            echo "WARNING: Cannot find data partition (label: $DATA_LABEL) — factory reset will be incomplete"
        fi
    else
        echo "Data partition already mounted at $DATA_MOUNT"
    fi

    # ---- VAULT-DEPENDENT SETUP ----
    # In ephemeral mode, the LUKS vault was never unlocked, /dev/mapper/vault
    # does not exist, and $VAULT_MOUNT is just an empty directory (not a
    # mountpoint). Writing the seeds dir or sentinel there would create
    # phantom files on the root overlay. Skip this entire block.
    if [ "$EPHEMERAL_MODE" != "1" ]; then
        # Ensure the seeds directory exists inside the vault BEFORE Chromium starts.
        # The vault-aware code paths (master-seed.json autosave) write directly
        # to this directory. Chromium's default download goes to TRANSFER instead.
        sudo mkdir -p "$VAULT_MOUNT/seeds"
        sudo chown "$(whoami)" "$VAULT_MOUNT/seeds"
        sudo chmod 700 "$VAULT_MOUNT/seeds"

        # Provision the 2FA Backup directory at boot, exactly like codex/ and
        # passphrases/ are created below (and seeds/ above). The whole session —
        # boot script, File Router daemon, and Chromium — runs as root, so
        # ownership is irrelevant; what matters is that the directory EXISTS
        # before the daemon tries to mv into it. The daemon's own lazy mkdir is
        # belt-and-braces, but creating it here guarantees presence on first save.
        # chmod 700 keeps the secrets dir as tight as seeds/.
        mkdir -p "$VAULT_MOUNT/twofa"
        chmod 700 "$VAULT_MOUNT/twofa"
        # Documents (DOCUMENTS_DESIGN.md): files imported from the Transfer
        # Drive. safekeep-documents.py routes them here and keeps the index.
        mkdir -p "$VAULT_MOUNT/documents"
        chmod 700 "$VAULT_MOUNT/documents"

        # ── Write the Vault Sentinel ──
        # This file proves to the browser that the REAL LUKS partition is mounted,
        # not a tmpfs/overlayfs ghost directory. The sentinel contains the dm-crypt
        # UUID from /dev/mapper/vault, which is only available after cryptsetup
        # successfully opens the encrypted volume. The browser checks for this file
        # before every save operation — if it's missing or malformed, saves are
        # blocked to prevent data loss to volatile RAM.
        SENTINEL_FILE="$VAULT_MOUNT/seeds/.vault-sentinel.json"
        VAULT_UUID=""
        if [ -e "/dev/mapper/$MAPPER_NAME" ]; then
            VAULT_UUID=$(sudo cryptsetup luksUUID "/dev/mapper/$MAPPER_NAME" 2>/dev/null || true)
            # Fallback: try the dmsetup info approach
            if [ -z "$VAULT_UUID" ]; then
                VAULT_UUID=$(sudo dmsetup info "$MAPPER_NAME" --noheadings -c -o uuid 2>/dev/null || true)
            fi
        fi
        # Even if UUID extraction fails, write a sentinel with the mapper presence
        # as proof. An empty UUID still proves cryptsetup ran (the mapper exists).
        if [ -e "/dev/mapper/$MAPPER_NAME" ]; then
            echo "{\"uuid\":\"${VAULT_UUID}\",\"mapper\":\"$MAPPER_NAME\",\"ts\":$(date +%s)}" > "$SENTINEL_FILE"
            echo "Vault sentinel written (UUID: ${VAULT_UUID:-unknown})"
        else
            echo "WARNING: /dev/mapper/$MAPPER_NAME not found — vault sentinel NOT written"
            echo "Saves will be blocked by the browser until the vault is properly unlocked."
        fi
    else
        echo "TEMPORARY SESSION: skipping seeds directory and vault sentinel (vault never unlocked)."
    fi

    # Mount the exFAT Transfer partition so the user can exchange files
    # with Mac/Windows machines. This is the ONLY drive visible in the
    # file explorer — all internal partitions are hidden by udev rules.
    #
    # CRITICAL DECOUPLING (task #91): this block runs UNCONDITIONALLY,
    # OUTSIDE the `[ "$EPHEMERAL_MODE" != "1" ]` guard above. The
    # Transfer Drive is a plaintext, non-sensitive partition used strictly
    # for air-gapped file transport — it has no cryptographic dependency
    # on the encrypted LUKS vault. A Temporary-mode user MUST retain full
    # read/write access to export signed PSBTs, addresses, and logs, since
    # that is the primary workflow a Temporary session exists to support.
    # Do NOT wrap this mount in an ephemeral guard.
    #
    # First try our explicit mount by label, then fall back to dynamic detection
    # in case an auto-mounter (udisks/gvfs) grabbed it first.
    TRANSFER_MOUNT=""
    TRANSFER_PART_DEV=$(blkid -L "TRANSFER" 2>/dev/null || true)
    if [ -n "$TRANSFER_PART_DEV" ]; then
        sudo mkdir -p "$TRANSFER_PREFERRED"
        if ! mountpoint -q "$TRANSFER_PREFERRED" 2>/dev/null; then
            if sudo mount -t exfat "$TRANSFER_PART_DEV" "$TRANSFER_PREFERRED" 2>/dev/null; then
                echo "Transfer partition mounted at $TRANSFER_PREFERRED"
            else
                echo "Warning: explicit mount failed, checking auto-mount..."
            fi
        fi
        if mountpoint -q "$TRANSFER_PREFERRED" 2>/dev/null; then
            TRANSFER_MOUNT="$TRANSFER_PREFERRED"
            sudo chown "$(whoami)" "$TRANSFER_MOUNT"
            sudo chmod 755 "$TRANSFER_MOUNT"
        fi
    fi

    # If explicit mount didn't work, try dynamic detection (auto-mounter may
    # have grabbed the drive at a different path like /media/$USER/TRANSFER)
    if [ -z "$TRANSFER_MOUNT" ]; then
        TRANSFER_MOUNT=$(find_transfer_drive)
        if [ -n "$TRANSFER_MOUNT" ]; then
            echo "Transfer drive detected via auto-mount at $TRANSFER_MOUNT"
        else
            echo "Warning: TRANSFER partition not found. Airlock not available."
        fi
    fi

    # Write the resolved path so the frontend (boot.js) can read it at runtime
    # via fetch(). This bridges the gap between dynamic bash detection and the
    # browser's hardcoded TRANSFER_ROOT constant.
    #
    # EPHEMERAL-MODE HANDLING (task #91): in Temporary sessions the encrypted
    # vault was never unlocked, so $VAULT_MOUNT/seeds/ does NOT exist and
    # writing the path file there would either fail with "No such file or
    # directory" (cosmetic noise) or land as a phantom file on the root
    # overlay (a minor write leak to the unencrypted OS partition). Skip
    # the write entirely — the frontend's _resolveTransferRoot() already
    # catches fetch failures and falls back to the default
    # /media/safekeep-transfer mount point, which is exactly where the
    # block above just mounted the drive. No functional loss.
    if [ "$EPHEMERAL_MODE" = "1" ]; then
        echo "TEMPORARY SESSION: skipping .transfer-mount-path write (frontend uses default /media/safekeep-transfer)."
    else
        TRANSFER_PATH_FILE="$VAULT_MOUNT/seeds/.transfer-mount-path"
        if [ -n "$TRANSFER_MOUNT" ]; then
            echo "$TRANSFER_MOUNT" > "$TRANSFER_PATH_FILE"
            echo "Transfer path written to $TRANSFER_PATH_FILE → $TRANSFER_MOUNT"
        else
            echo "" > "$TRANSFER_PATH_FILE"
        fi
    fi

    # --- Generate Archive Index for Reliquary Restore UI ---
    # The browser cannot list directory contents via file:// protocol.
    # We pre-generate a JSON index of all archive artifacts on the
    # transfer drive so SafeKeepOS.listBackups() can fetch it.
    #
    # The index includes two file kinds:
    #   • *.7z  — encrypted Reliquary backups (used for restore)
    #   • *.json — hardware-wallet exports (e.g. safekeep-nunchuk.json
    #              produced by The Armory's "Download JSON" button)
    # The index file itself (.backups-index.json) is excluded by the
    # leading-dot filter since it is a hidden dotfile and should never
    # be listed as a user artifact.
    #
    # The browser-side UI classifies each entry by extension and
    # renders .json files as read-only "Export" rows (no unlock prompt).
    regenerate_backups_index() {
        local TRANSFER_DIR="$1"
        [ -d "$TRANSFER_DIR" ] || return 0
        local IDX_FILE="$TRANSFER_DIR/.backups-index.json"
        (
            echo "["
            local FIRST=true
            # ls -1t sorts newest-first across BOTH extensions. If either
            # glob has zero matches the shell expands it back to the
            # literal pattern; the outer 2>/dev/null and the `-f` test
            # below filter those non-files cleanly.
            for f in $(ls -1t "$TRANSFER_DIR"/*.7z "$TRANSFER_DIR"/*.json 2>/dev/null); do
                [ -f "$f" ] || continue
                local BN
                BN=$(basename "$f")
                # Skip our own hidden index file if a stray glob ever
                # picked it up (case: dotglob-enabled shells).
                case "$BN" in
                    .backups-index.json|.backups*) continue ;;
                esac
                if [ "$FIRST" = true ]; then
                    FIRST=false
                else
                    echo ","
                fi
                echo "  \"$BN\""
            done
            echo "]"
        ) > "$IDX_FILE"
    }

    if [ -d "$TRANSFER_MOUNT" ]; then
        BACKUPS_INDEX="$TRANSFER_MOUNT/.backups-index.json"
        regenerate_backups_index "$TRANSFER_MOUNT"
        echo "Backups index: $(cat "$BACKUPS_INDEX" | tr -d '\n')"
    fi

    # Update files on the Transfer Drive (names only), for the Dashboard's
    # Health card, which says an update is ready when one is newer than
    # this SafeKeep. Written to the signal folder (RAM), not the Transfer
    # Drive. Only names that the updater itself would take; the updater
    # still checks each file's signature before anything is installed.
    mkdir -p /tmp/safekeep-signals
    python3 -I - "${TRANSFER_MOUNT:-}" /tmp/safekeep-signals/update-files.json <<'UPDATE_FILES_PY' || true
import json, os, re, sys
d, out = sys.argv[1], sys.argv[2]
NAME = re.compile(r'^SafeKeep-Update-[A-Za-z0-9._-]{1,80}( \(\d{1,3}\))?\.tar$')
names = []
if d and os.path.isdir(d):
    try:
        names = sorted(n for n in os.listdir(d) if NAME.match(n)
                       and os.path.isfile(os.path.join(d, n)) and not os.path.islink(os.path.join(d, n)))[:20]
    except OSError:
        names = []
with open(out + '.tmp', 'w') as f:
    json.dump(names, f)
os.replace(out + '.tmp', out)
UPDATE_FILES_PY

    # --- Rescue orphaned .meta.json sidecars from seeds/ ---
    # If a previous session had the race condition where the File Router
    # moved a .html to codex/ but the .meta.json arrived in seeds/ after,
    # rescue those orphans now BEFORE building the index.
    for ORPHAN in "$SEED_DIR"/*.meta.json; do
        [ -f "$ORPHAN" ] || continue
        ORPHAN_SLUG="$(basename "$ORPHAN" .meta.json)"
        if [ -f "$VAULT_MOUNT/codex/${ORPHAN_SLUG}.html" ]; then
            mv "$ORPHAN" "$VAULT_MOUNT/codex/$(basename "$ORPHAN")" 2>/dev/null
            echo "Boot: rescued orphaned $(basename "$ORPHAN") → codex/"
        fi
    done

    # --- Generate Codex Index for boot-time note loading ---
    # The browser cannot list directory contents via file:// protocol.
    # We pre-generate a JSON index of all notes in codex/ so
    # SafeKeepOS can populate _codexStore at boot time.
    #
    # Task #213 (data-loss bugfix): The JS layer (shared/boot.js Sprint 22)
    # was refactored to write notes as a SINGLE .html file with metadata
    # embedded as a leading HTML comment of the form
    #   <!--SAFEKEEP_META:{"title":"…","slug":"…","updatedAt":"…"}-->
    # The previous implementation here scanned *.meta.json sidecars only.
    # Because the JS no longer writes sidecars, the loop was producing an
    # empty array → empty in-memory store on boot → notes invisible after
    # a backup/restore cycle (the .html files were on disk but unindexed).
    #
    # New strategy: scan *.html files directly, extract the embedded
    # SAFEKEEP_META JSON from the first line, and emit it. Falls back to
    # any legacy .meta.json sidecar if no embedded header is present, so
    # older notes saved before Sprint 22 still hydrate correctly.
    # -------------------------------------------------------------------
    # DELETING A NOTE OR A SAVED PASSPHRASE
    # -------------------------------------------------------------------
    # The app can't delete vault files, so it downloads a request:
    #   SKREMOVE-<16 hex>.skrm   {"kind": "note" | "passphrase", "slug": "..."}
    # Untrusted data: the slug must be a plain name, and only that entry's
    # own files in codex/ or passphrases/ (and an older copy of it still
    # waiting in seeds/) are deleted. Run at boot before the indexes are
    # made, and by the File Router. Prints how many requests were done.
    #
    # Before this the app sent an empty file instead: a note came back as an
    # empty one at the next start, and a passphrase was never deleted at all.
    # Those empty leftovers hold nothing and are cleared here too (a saved
    # note is never 0 bytes; it starts with its details).
    _skb_removals() {
        python3 -I - "$SEED_DIR" "$VAULT_MOUNT" <<'SKREMOVE_PY'
import json, os, re, stat, sys
seeds, vault = sys.argv[1], sys.argv[2]
KINDS = {'note': ('codex', ('.html', '.meta.json', '.txt')),
         'passphrase': ('passphrases', ('.json', '.meta.json', '.txt'))}
done = 0

def names(d):
    try:
        return sorted(os.listdir(d))
    except OSError:
        return []

def plain(p):
    try:
        st = os.lstat(p)
    except OSError:
        return None
    return st if stat.S_ISREG(st.st_mode) else None

for n in names(seeds):
    if not re.fullmatch(r'SKREMOVE-[0-9a-f]{16}\.skrm', n):
        continue
    req = os.path.join(seeds, n)
    st = plain(req)
    try:
        if not st or st.st_size > 1024:
            raise ValueError
        with open(req, encoding='utf-8') as f:
            data = json.load(f)
        folder, exts = KINDS[data['kind']]
        slug = data['slug']
        if not re.fullmatch(r'[a-z0-9_-]{1,100}', slug):
            raise ValueError
    except (OSError, ValueError, KeyError, TypeError):
        print('File Router: refused a delete request', file=sys.stderr)
    else:
        # "slug (1).json" is the browser's name for a second copy.
        mine = re.compile(re.escape(slug) + r'( \(\d{1,3}\))?(' + '|'.join(re.escape(e) for e in exts) + r')')
        for d in (os.path.join(vault, folder), seeds):
            for m in names(d):
                p = os.path.join(d, m)
                s = plain(p)
                if not s or not mine.fullmatch(m):
                    continue
                # In seeds/: only what was saved before the delete.
                if d == seeds and (s.st_mtime_ns > st.st_mtime_ns or m.startswith(('master-seed', 'seed-vault'))):
                    continue
                os.remove(p)
        done += 1
    try:
        os.remove(req)
    except OSError:
        pass
print(done)
SKREMOVE_PY
    }

    # Write the two lists the app reads: codex/.codex-index.json (each note's
    # title, name and date) and passphrases/.passphrase-index.json. Run at
    # boot, by the File Router after it files something, and after a restore.
    # Every file is read on its own: one that is damaged costs only its own
    # entry (a note is still listed, under its file name), never the list.
    #
    # A note starts with <!--SAFEKEEP_META:{"title":…}-->. The JSON is read as
    # JSON, not cut at the first "-->": a title may hold those characters.
    _skb_write_indexes() {
        python3 -I - "$VAULT_MOUNT" <<'INDEX_PY'
import json, os, sys
vault = sys.argv[1]
PREFIX = '<!--SAFEKEEP_META:'

def files(d, ext):
    try:
        names = sorted(os.listdir(d))
    except OSError:
        return []
    return [n for n in names if n.endswith(ext) and not n.startswith('.') and os.path.isfile(os.path.join(d, n))]

def as_dict(read):
    try:
        v = read()
    except (OSError, ValueError, RecursionError):
        return None
    return v if isinstance(v, dict) else None

def header(path):
    with open(path, encoding='utf-8', errors='replace') as f:
        line = f.readline(65536)
    if not line.startswith(PREFIX):
        raise ValueError
    return json.JSONDecoder().raw_decode(line, len(PREFIX))[0]

def load(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)

def write(path, entries):
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(entries, f)
    os.replace(tmp, path)

codex, notes = os.path.join(vault, 'codex'), []
for n in files(codex, '.html'):
    slug = n[:-5]
    meta = (as_dict(lambda: header(os.path.join(codex, n)))
            or as_dict(lambda: load(os.path.join(codex, slug + '.meta.json')))   # notes from before the header
            or {'title': slug, 'updatedAt': ''})
    meta['slug'] = slug   # the file is what the app opens
    notes.append(meta)
passdir, passes = os.path.join(vault, 'passphrases'), []
for n in files(passdir, '.json'):
    entry = as_dict(lambda: load(os.path.join(passdir, n)))
    if entry is None:
        print('Indexes: skipped an unreadable passphrase file')
    else:
        passes.append(entry)
for d, name, entries in ((codex, '.codex-index.json', notes), (passdir, '.passphrase-index.json', passes)):
    os.makedirs(d, exist_ok=True)
    write(os.path.join(d, name), entries)
print('Indexes: %d note(s), %d passphrase(s)' % (len(notes), len(passes)))
INDEX_PY
    }

    # Tell the app which of the vault's list files exist. A file:// read of a
    # missing file and one that fails look the same to it; without this a
    # failed read looked like an empty list, and the next save replaced the
    # whole file with it. In RAM, so it still works when the vault is full.
    # Run at boot, by the File Router every cycle, after a restore, and right
    # after a watcher stores or removes one of them.
    _skb_vault_files() {
        local F LIST="" BODY OUT="/tmp/safekeep-signals/VAULT_FILES.json"
        # An unreadable vault says nothing about what exists: keep the last list.
        ls "$VAULT_MOUNT/seeds" >/dev/null 2>&1 || return 0
        for F in seeds/seed-vault.json settings/saved-wallets.json settings/receive-index.json \
                 settings/signature-history.json twofa/2fa-backup.json; do
            [ -e "$VAULT_MOUNT/$F" ] && LIST="$LIST,\"$F\""
        done
        BODY="{\"files\":[${LIST#,}]}"
        [ "$(cat "$OUT" 2>/dev/null)" = "$BODY" ] && return 0
        mkdir -p "${OUT%/*}"
        printf '%s\n' "$BODY" > "$OUT.$BASHPID" && mv -f "$OUT.$BASHPID" "$OUT"
    }

    # Backup and restore requests carry an id, and every result repeats it, so
    # the app never takes an earlier request's result for its own.
    # The id in a request file; empty when there is none or it isn't plain.
    _rlq_id() {
        python3 -I -c '
import json, re, sys
try:
    with open(sys.argv[1]) as f:
        i = json.load(f).get("id")
    print(i if isinstance(i, str) and re.fullmatch("[A-Za-z0-9]{1,40}", i) else "")
except Exception:
    print("")
' "$1" 2>/dev/null
    }
    # _rlq_result FILE ID JSON: write a result in one step.
    _rlq_result() {
        local BODY="$3"
        [ -n "$2" ] && BODY="{\"id\":\"$2\",${BODY#\{}"
        printf '%s\n' "$BODY" > "$1.tmp" && mv -f "$1.tmp" "$1"
    }
    # _rlq_fail FILE ID MESSAGE: the same for an error with any text in it.
    _rlq_fail() {
        _rlq_result "$1" "$2" "$(python3 -I -c 'import json, sys; print(json.dumps({"ok": False, "error": sys.argv[1]}))' "$3")"
    }
    # _rlq_begin RESULT ACK ID: clear what an earlier request left behind and
    # tell the app that the work has started: it then waits for the end.
    _rlq_begin() {
        rm -f "$1" "$2"
        [ -n "$3" ] && _rlq_result "$1" "$3" '{"working":true}'
        return 0
    }
    # _rlq_wait_ack RESULT ACK ID TRIGGER...: keep the result until the app has
    # read it, 120 s at most, or until its next request (any TRIGGER). An
    # answer to an earlier request doesn't count. True when the app answered.
    _rlq_wait_ack() {
        local RES="$1" ACK="$2" ID="$3" WAITED=0 SEEN=1 ACK_ID T
        shift 3
        while [ $WAITED -lt 120 ]; do
            if [ -f "$ACK" ]; then
                ACK_ID=$(_rlq_id "$ACK")
                rm -f "$ACK"
                if [ -z "$ACK_ID" ] || [ "$ACK_ID" = "$ID" ]; then SEEN=0; break; fi
            fi
            for T in "$@"; do [ -f "$T" ] && break 2; done
            sleep 1
            WAITED=$((WAITED + 1))
        done
        rm -f "$RES" "$ACK"
        return $SEEN
    }

    if [ "$EPHEMERAL_MODE" != "1" ]; then
        _skb_removals >/dev/null || true
        find "$VAULT_MOUNT/codex" -maxdepth 1 -type f -name '*.html' -size 0 -delete 2>/dev/null || true
        find "$SEED_DIR" -maxdepth 1 -type f -name '*.json' ! -name 'master-seed*' ! -name 'seed-vault*' -size 0 -delete 2>/dev/null || true
    fi

    CODEX_INDEX_DIR="$VAULT_MOUNT/codex"
    mkdir -p "$CODEX_INDEX_DIR" 2>/dev/null
    mkdir -p "$VAULT_MOUNT/passphrases" 2>/dev/null
    _skb_write_indexes
    [ "$EPHEMERAL_MODE" = "1" ] || _skb_vault_files

    # --- Documents: finish any import that fully arrived before the last
    # shutdown, drop half-arrived requests, then write the index the app
    # reads (DOCUMENTS_DESIGN.md). Fixed logic in the helper; no request
    # content is ever run.
    DOCUMENTS_HELPER="/usr/local/lib/safekeep/safekeep-documents.py"
    if [ "$EPHEMERAL_MODE" != "1" ] && [ -f "$DOCUMENTS_HELPER" ]; then
        python3 -I "$DOCUMENTS_HELPER" route "$SEED_DIR" "$VAULT_MOUNT/documents"
        python3 -I "$DOCUMENTS_HELPER" cleanup "$SEED_DIR"
        python3 -I "$DOCUMENTS_HELPER" index "$VAULT_MOUNT/documents"
    fi

    # --- What changed since the last backup, for the Dashboard's Health
    # card. Compared now and every 10 seconds while the vault is open; the
    # helper rewrites .backup-changes.json only when the answer changes.
    # Its record (.last-backup-state.json) is written after each backup.
    BACKUP_STATE_HELPER="/usr/local/lib/safekeep/safekeep-backup-state.py"
    if [ "$EPHEMERAL_MODE" != "1" ] && [ -f "$BACKUP_STATE_HELPER" ]; then
        python3 -I "$BACKUP_STATE_HELPER" compare "$VAULT_MOUNT" >/dev/null 2>&1 || true
        (
            while mountpoint -q "$VAULT_MOUNT" 2>/dev/null; do
                sleep 10
                python3 -I "$BACKUP_STATE_HELPER" compare "$VAULT_MOUNT" >/dev/null 2>&1 || true
            done
        ) &
    fi

    # --- Signal directory (tmpfs) for OS protocol files ---
    # Used for non-seed protocol signals (e.g. POWER_ACTION.txt) that
    # must survive Chromium's exit but never touch encrypted storage.
    # Lives on /tmp (tmpfs → RAM-only) so it is cleared on every boot
    # cycle automatically. Still cleared explicitly here to defeat any
    # stale signal left behind from a previous Chromium crash.
    SIGNAL_DIR="/tmp/safekeep-signals"
    mkdir -p "$SIGNAL_DIR"
    rm -f "$SIGNAL_DIR"/POWER_ACTION.txt 2>/dev/null || true
    chmod 1777 "$SIGNAL_DIR" 2>/dev/null || true
    echo "Signal dir: $SIGNAL_DIR (tmpfs, cleared of stale signals)"

    # --- Pick Chromium's DownloadDirectory based on boot mode ---
    # Normal boot: the encrypted vault is mounted; downloads (master-seed.json,
    #   WIPE_TRIGGER, POWER_ACTION, etc.) must land in $SEED_DIR so they are
    #   encrypted at rest.
    # Ephemeral boot: the vault is NEVER unlocked. $SEED_DIR does not exist.
    #   Route downloads to the tmpfs signal dir — any seed-material download
    #   would already be blocked upstream by the Amnesia / Volatile firewall.
    if [ "$EPHEMERAL_MODE" = "1" ]; then
        CHROMIUM_DOWNLOAD_DIR="$SIGNAL_DIR"
        POWER_ACTION_READ_PATH="$SIGNAL_DIR/POWER_ACTION.txt"
    else
        CHROMIUM_DOWNLOAD_DIR="$SEED_DIR"
        POWER_ACTION_READ_PATH="$SEED_DIR/POWER_ACTION.txt"
        # Defeat stale signal files from a previous Chromium run in this boot
        rm -f "$POWER_ACTION_READ_PATH" 2>/dev/null || true
    fi

    # --- Write Chromium enterprise policy at launch time ---
    # This overwrites any stale policy baked in at build time.
    #
    # CRITICAL (normal boot): DownloadDirectory MUST point to the encrypted
    # vault's seeds directory — NOT the unencrypted TRANSFER partition.
    # The master-seed.json is written via a Blob <a download="master-seed.json">
    # click, and Chromium routes that to whatever DownloadDirectory says.
    #
    # PromptForDownloadLocation = false: silent download, no dialog.
    # This ensures the seed file lands on the LUKS partition every time.
    #
    # For PSBT / Optical Transfer exports, the app explicitly creates a save
    # dialog or writes to a different filename — those are handled in-app.
    POLICY_DIR="/etc/chromium/policies/managed"
    sudo mkdir -p "$POLICY_DIR"
    # DeveloperToolsAvailability=2 → "DeveloperToolsDisallowed". This is
    # the managed-policy-level kill switch for F12 / Ctrl+Shift+I and
    # every URL-based DevTools entry point. It cannot be re-enabled by
    # the user and persists across Chromium updates. Paired with the
    # --disable-dev-tools command-line flag below for belt-and-braces.
    # ClipboardAllowedForUrls: the app's own Paste buttons (Encrypted
    # Notes) read the clipboard, which Chromium otherwise asks about in a
    # permission prompt. Only our file:// page is covered; there is no
    # other page in the kiosk.
    sudo tee "$POLICY_DIR/safekeep.json" > /dev/null << POLICYEOF
{
    "DownloadDirectory": "$CHROMIUM_DOWNLOAD_DIR",
    "DefaultDownloadDirectory": "$CHROMIUM_DOWNLOAD_DIR",
    "PromptForDownloadLocation": false,
    "AutomaticDownloadsAllowedForUrls": ["file://*", "file:///*"],
    "DefaultAutomaticDownloadsSetting": 1,
    "ClipboardAllowedForUrls": ["file://*", "file:///*"],
    "DeveloperToolsAvailability": 2
}
POLICYEOF
    echo "Chromium policy: downloads → $CHROMIUM_DOWNLOAD_DIR"
    echo "Chromium policy: DevTools disallowed (DeveloperToolsAvailability=2)"
    echo "Chromium policy: automatic (multiple) downloads allowed for file:// (no 'download multiple files' prompt)"
    echo "Chromium policy: clipboard reading allowed for file:// (Paste works without a permission prompt)"
    echo "Power-action read path: $POWER_ACTION_READ_PATH"

    # Probe the vault for an existing master seed.
    # If the file exists and is NOT a wiped marker, tell the frontend
    # the vault is already initialized so it can lock out seed creation.
    # In ephemeral mode the vault is sealed — there is no seed file to probe,
    # and the frontend should drop straight into startEphemeralSession().
    #
    # CRITICAL — HASH FRAGMENTS, NOT QUERY STRINGS:
    # Chromium treats query strings (?foo=bar) on file:/// URIs as part of
    # the literal filename — it looks for a file called "boot.html?foo=bar"
    # on disk and crashes with ERR_FILE_NOT_FOUND. Hash fragments (#foo=bar)
    # are handled client-side by the browser and never hit the filesystem
    # layer, so they load correctly. boot.html reads these via
    # window.location.hash. DO NOT revert to "?".
    SEED_FILE="$VAULT_MOUNT/seeds/master-seed.json"
    LAUNCH_URL="$CHROMIUM_BASE_URL"

    # A flash drive set not to keep the seed (Device Options → Seed storage,
    # see the Seed Storage Watcher) must never boot into a stored seed, even
    # one a restored backup brought back: delete it before the probe.
    if [ "$EPHEMERAL_MODE" != "1" ] && [ -f "$VAULT_MOUNT/settings/seed-storage.json" ] \
        && grep -q '"keepSeed": *false' "$VAULT_MOUNT/settings/seed-storage.json" 2>/dev/null; then
        for _sf in "$VAULT_MOUNT"/seeds/master-seed*.json "$VAULT_MOUNT"/seeds/seed-vault*.json; do
            [ -f "$_sf" ] || continue
            shred -u -n 1 -z "$_sf" 2>/dev/null || rm -f "$_sf"
            echo "Seed storage: this flash drive doesn't keep the seed; removed a stored one."
        done
        sync
    fi

    if [ "$EPHEMERAL_MODE" = "1" ]; then
        LAUNCH_URL="${CHROMIUM_BASE_URL}#ephemeral=true"
        echo "TEMPORARY SESSION: launching with #ephemeral=true (RAM-only, vault bypassed)."
    elif [ -f "$SEED_FILE" ]; then
        # Check whether the file is a wiped marker (contains __SAFEKEEP_WIPED__)
        if ! grep -q '__SAFEKEEP_WIPED__' "$SEED_FILE" 2>/dev/null; then
            echo "Existing master seed detected — launching in initialized mode."
            LAUNCH_URL="${CHROMIUM_BASE_URL}#state=initialized"
        else
            echo "Wiped marker found — launching in welcome mode (clean base URL)."
        fi
    else
        echo "No seed file — launching in welcome mode (clean base URL)."
    fi

    # -------------------------------------------------------------------
    # WIPE WATCHER DAEMON — TWO-PHASE CRYPTOGRAPHIC FACTORY RESET
    # -------------------------------------------------------------------
    # The web app (boot.js) cannot delete files from the OS filesystem.
    # To perform a Factory Reset, it silently downloads a trigger file:
    #   /media/.safekeep-vault/seeds/WIPE_TRIGGER.txt
    #
    # This is PHASE 1 of a two-phase cryptographic wipe:
    #
    #   PHASE 1 (here, immediate — best-effort content deletion):
    #     1. Delete master-seed.json (fast rm — browser polls for this)
    #     2. rm -rf codex/, passphrases/, settings/ (best-effort)
    #     3. Clean all remaining files from seeds/
    #     4. Write .wipe_pending flag to the DATA partition (persists)
    #     5. Remove trigger file (signals browser that Phase 1 is done)
    #     6. sync to flush writes
    #
    #   PHASE 2 (next boot, before vault unlock — cryptographic kill):
    #     The boot-time check near the top of this script detects
    #     .wipe_pending, zeroes the 16MB LUKS header (destroying all
    #     keyslots and the volume master key), deletes the vault file,
    #     removes the setup marker, and goes straight into first-boot
    #     setup in the same boot.
    #
    # WHY TWO PHASES:
    #   - File-level shred is INEFFECTIVE on SSDs (wear leveling moves
    #     data to new blocks; the old blocks may retain the original
    #     content). Shredding gives a false sense of security.
    #   - LUKS header destruction is the ONLY reliable guarantee:
    #     without keyslots, the volume master key is unrecoverable,
    #     making ALL data inside the LUKS container cryptographically
    #     inaccessible — regardless of what's on the raw blocks.
    #   - Phase 1 provides immediate UI feedback (master-seed gone →
    #     Welcome screen) and best-effort cleanup of plaintext files.
    #     Phase 2 provides the cryptographic guarantee on next boot.
    #
    # CRITICAL: The Transfer Drive (/media/safekeep-transfer/) is NEVER
    # touched. User .7z backups and .psbt exports are preserved across
    # factory resets. Only the encrypted LUKS vault is wiped.
    WIPE_TRIGGER="$SEED_DIR/WIPE_TRIGGER.txt"

    # In ephemeral mode the vault was never unlocked, so $SEED_DIR does not
    # exist and there is no vault content to wipe. A factory reset in
    # ephemeral mode is a no-op from the browser's perspective (RAM clears
    # on poweroff), so we skip the wipe watcher entirely. WIPE_WATCHER_PID
    # is left empty; the `kill "$WIPE_WATCHER_PID"` call after Chromium
    # exits is silenced by its trailing `|| true`.
    WIPE_WATCHER_PID=""
    if [ "$EPHEMERAL_MODE" = "1" ]; then
        echo "TEMPORARY SESSION: wipe watcher skipped (nothing to wipe in RAM-only session)."
    else
    (
        while true; do
            if [ -f "$WIPE_TRIGGER" ]; then
                echo "SafeKeep Wipe Watcher: trigger detected — executing two-phase factory reset (Phase 1)..."
                echo "SafeKeep Wipe Watcher: VAULT_MOUNT=$VAULT_MOUNT  DATA_MOUNT=$DATA_MOUNT"

                # ============================================================
                # CRITICAL SAFEGUARD: NEVER touch the Transfer Drive.
                # The transfer partition (/media/safekeep-transfer/) holds the
                # user's .7z Reliquary backups and .psbt exports. Factory reset
                # destroys ONLY the encrypted vault contents.
                # ============================================================

                # --- Pre-flight: verify vault is mounted ---
                if ! mountpoint -q "$VAULT_MOUNT" 2>/dev/null; then
                    echo "SafeKeep Wipe Watcher: CRITICAL — vault not mounted at $VAULT_MOUNT, cannot wipe!"
                    rm -f "$WIPE_TRIGGER"
                    continue
                fi
                echo "SafeKeep Wipe Watcher: vault confirmed mounted at $VAULT_MOUNT"

                # 1) Delete master-seed.json (the browser polls for this)
                #    Fast rm — no shred. LUKS destruction on next boot is
                #    the real cryptographic guarantee, not file-level overwrites.
                for f in "$SEED_DIR"/master-seed*.json; do
                    if [ -f "$f" ]; then
                        sudo rm -f "$f"
                        echo "SafeKeep Wipe Watcher: deleted $(basename "$f")"
                    fi
                done

                # 2) Wipe vault application data (codex notes, passphrases, settings)
                #    Uses sudo + explicit verification. If any deletion fails,
                #    Phase 2 LUKS destruction covers it — without keyslots the
                #    data is cryptographically unrecoverable.
                for dir in codex passphrases twofa settings documents; do
                    VAULT_SUBDIR="$VAULT_MOUNT/$dir"
                    if [ -d "$VAULT_SUBDIR" ]; then
                        echo "SafeKeep Wipe Watcher: rm -rf $VAULT_SUBDIR ..."
                        sudo rm -rf "$VAULT_SUBDIR"
                        # Verify deletion
                        if [ -d "$VAULT_SUBDIR" ]; then
                            echo "SafeKeep Wipe Watcher: WARNING — $dir still exists after rm -rf!"
                        else
                            echo "SafeKeep Wipe Watcher: deleted vault/$dir ✓"
                        fi
                    else
                        echo "SafeKeep Wipe Watcher: vault/$dir does not exist, skipping"
                    fi
                done

                # 3) Clean all remaining files from seeds/ directory
                for f in "$SEED_DIR"/*; do
                    if [ -f "$f" ] && [ "$(basename "$f")" != "WIPE_TRIGGER.txt" ]; then
                        sudo rm -f "$f"
                    fi
                done
                echo "SafeKeep Wipe Watcher: seeds/ directory cleaned"

                # 4) Write the .wipe_pending flag to the DATA partition.
                #    This flag persists across reboot (ext4, not casper overlay).
                #    On next boot, safekeep-boot detects it and executes Phase 2:
                #    LUKS header destruction → vault file deletion → first-boot
                #    setup (same boot, no second reboot).
                #
                #    CRITICAL: Verify the data partition is actually mounted.
                #    If it's not (e.g., unmounted during unlock flow), re-mount
                #    it now. Without this, the flag goes to tmpfs and is lost.
                if ! mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
                    echo "SafeKeep Wipe Watcher: WARNING — data partition not mounted at $DATA_MOUNT, re-mounting..."
                    WIPE_DATA_DEV=$(blkid -L "$DATA_LABEL" 2>/dev/null || true)
                    if [ -n "$WIPE_DATA_DEV" ]; then
                        sudo mkdir -p "$DATA_MOUNT"
                        sudo mount "$WIPE_DATA_DEV" "$DATA_MOUNT"
                        echo "SafeKeep Wipe Watcher: data partition re-mounted at $DATA_MOUNT"
                    else
                        echo "SafeKeep Wipe Watcher: FATAL — cannot find data partition, .wipe_pending will NOT persist!"
                    fi
                fi

                # Double-check: is the data partition ACTUALLY mounted now?
                if mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
                    sudo bash -c "echo 'factory_reset_requested=$(date -u +%Y-%m-%dT%H:%M:%SZ)' > '$DATA_MOUNT/.wipe_pending'"
                    # Verify the flag was written
                    if [ -f "$DATA_MOUNT/.wipe_pending" ]; then
                        echo "SafeKeep Wipe Watcher: .wipe_pending flag written to persistent data partition ✓"
                        cat "$DATA_MOUNT/.wipe_pending"
                    else
                        echo "SafeKeep Wipe Watcher: FATAL — .wipe_pending flag write FAILED!"
                    fi
                else
                    echo "SafeKeep Wipe Watcher: FATAL — data partition still not mounted, Phase 2 will NOT fire on next boot!"
                fi

                # 5) Remove the trigger file — the browser polls for
                #    master-seed.json disappearance, NOT the trigger file.
                #    Removing it is just cleanup.
                sudo rm -f "$WIPE_TRIGGER"

                # 6) Flush ALL writes to persistent storage
                sync
                echo "SafeKeep Wipe Watcher: sync complete"

                echo "SafeKeep Wipe Watcher: Phase 1 complete. Content deleted, LUKS destruction queued for next boot."
                echo "SafeKeep Wipe Watcher: Transfer drive preserved."

                # 7) AUTO-REBOOT — trigger Phase 2 immediately.
                #    Phase 2 (LUKS header destruction) runs at boot time, so
                #    the machine MUST reboot for it to fire. Without this, the
                #    browser just shows the Welcome screen in the same session
                #    and the user never reboots — leaving the LUKS volume intact.
                echo "SafeKeep Wipe Watcher: rebooting to execute Phase 2 (LUKS destruction)..."
                # -------------------------------------------------------------------
                # REBOOT FENCE — prevents factory-reset race condition
                # -------------------------------------------------------------------
                # `sudo reboot` returns exit 0 the INSTANT it signals systemd, but
                # the OS takes ~10 seconds to tear down the session. Without a
                # fence, this subshell returns to the `while true` loop and keeps
                # polling during the shutdown window, while the browser UI in the
                # main process flashes the Recovery/Restore menu to the user.
                #
                # `exec sleep infinity` REPLACES this subshell with a sleep process
                # that can never return. When systemd brings the system down, sleep
                # is killed cleanly as part of shutdown.
                #
                # Same pattern as setup-vault.sh's first-boot fence.
                # -------------------------------------------------------------------
                sudo systemctl reboot 2>/dev/null || sudo reboot || true
                exec sleep infinity
            fi
            sleep 1
        done
    ) &
    WIPE_WATCHER_PID=$!
    echo "Wipe watcher daemon started (PID $WIPE_WATCHER_PID)"
    fi  # end: if [ "$EPHEMERAL_MODE" = "1" ] ... else (wipe watcher block)

    # -------------------------------------------------------------------
    # RELIQUARY WATCHER DAEMON — ENCRYPTED BACKUP EXECUTION
    # -------------------------------------------------------------------
    # The web app (boot.js) cannot execute shell commands. To create a .7z
    # encrypted backup (or write an export file to the transfer drive), it
    # silently downloads a trigger file describing the REQUEST:
    #   /media/.safekeep-vault/seeds/RELIQUARY_TRIGGER.json
    #   { "action": "create", "selections": [...], "dateStr": "YYYY-MM-DD",
    #     "password": "..." }
    #   { "action": "export-file", "filename": "...", "content_b64": "..." }
    #
    # SECURITY: the trigger is treated as UNTRUSTED DATA. It never contains
    # a shell command, and nothing in it is ever run through a shell. The
    # watcher only accepts the two actions above, validates every field
    # (backup items come from a fixed list, filenames may not contain path
    # separators), and calls 7z itself with an argument list. The trigger
    # holds the backup password, so it is deleted the moment it is read.
    #
    # This background loop watches for that file and, when found:
    #   1. Validates the transfer drive is actually mounted and writable
    #   2. Validates that 7z (p7zip-full) is installed
    #   3. Validates the request and performs it (no shell involved)
    #   4. Writes a result file for the web app to poll:
    #      /media/.safekeep-vault/seeds/RELIQUARY_RESULT.json
    #      → { "ok": true, "filename": "Safekeep_backup_2026-04-07.7z" }
    #      → { "ok": false, "error": "Transfer drive not mounted" }
    #   5. Cleans up trigger + result after the web app acknowledges
    #
    # CRITICAL: The 7z command writes ONLY to /media/safekeep-transfer/
    # (the exFAT transfer partition). It reads from the encrypted vault.
    # The trigger/result files live in the vault seeds dir (LUKS-encrypted).
    RELIQUARY_TRIGGER="$SEED_DIR/RELIQUARY_TRIGGER.json"
    RELIQUARY_RESULT="$SEED_DIR/RELIQUARY_RESULT.json"
    RELIQUARY_ACK="$SEED_DIR/RELIQUARY_ACK.json"

    (
        while true; do
            if [ -f "$RELIQUARY_TRIGGER" ]; then
                echo ".7z Backup Watcher: trigger detected — creating encrypted backup..."
                RLQ_ID=$(_rlq_id "$RELIQUARY_TRIGGER")
                _rlq_begin "$RELIQUARY_RESULT" "$RELIQUARY_ACK" "$RLQ_ID"

                # ── Pre-flight checks ──

                # 1) Dynamically detect the USB transfer drive
                USB_TARGET=$(find_transfer_drive)
                if [ -z "$USB_TARGET" ]; then
                    _rlq_result "$RELIQUARY_RESULT" "$RLQ_ID" '{"ok":false,"error":"No external USB transfer drive detected. Insert the USB drive and try again."}'
                    rm -f "$RELIQUARY_TRIGGER"
                    echo ".7z Backup Watcher: FAILED — no USB drive detected"
                    sleep 1
                    continue
                fi
                echo ".7z Backup Watcher: USB drive resolved → $USB_TARGET"

                # Writable check — try to touch a temp file
                WRITE_TEST="$USB_TARGET/.reliquary_write_test"
                if ! touch "$WRITE_TEST" 2>/dev/null; then
                    _rlq_fail "$RELIQUARY_RESULT" "$RLQ_ID" "USB drive at $USB_TARGET is read-only. Check filesystem or remount."
                    rm -f "$RELIQUARY_TRIGGER"
                    echo ".7z Backup Watcher: FAILED — USB drive is read-only"
                    sleep 1
                    continue
                fi
                rm -f "$WRITE_TEST" 2>/dev/null

                # 2) 7z must be installed
                if ! command -v 7z >/dev/null 2>&1; then
                    _rlq_result "$RELIQUARY_RESULT" "$RLQ_ID" '{"ok":false,"error":"7z (p7zip-full) is not installed. Run: sudo apt install p7zip-full"}'
                    rm -f "$RELIQUARY_TRIGGER"
                    echo ".7z Backup Watcher: FAILED — 7z not found"
                    sleep 1
                    continue
                fi

                # ── Validate and perform the request (no shell commands) ──
                # The helper below reads the trigger as plain data, deletes it
                # immediately (it contains the backup password), checks every
                # field against a fixed allowlist, and runs 7z directly with
                # an argument list. Its output contract is unchanged: on
                # success it prints RELIQUARY_FILE=<name> and exits 0.
                OUTPUT=$(python3 - "$RELIQUARY_TRIGGER" "$USB_TARGET" "$VAULT_MOUNT" 2>&1 <<'RELIQUARY_PY'
import base64, json, os, re, subprocess, sys

trigger, usb_target, vault = sys.argv[1], sys.argv[2], sys.argv[3]
MAX_TRIGGER_BYTES = 8 * 1024 * 1024
BACKUP_DIRS = {
    'codex': 'codex',
    'settings': 'settings',
    'cipher': 'passphrases',
    'twofa': 'twofa',
    'seed': 'seeds',
    'documents': 'documents',
}

def fail(msg):
    print(msg)
    sys.exit(3)

try:
    with open(trigger, 'rb') as f:
        raw = f.read(MAX_TRIGGER_BYTES + 1)
except OSError:
    fail('Could not read the backup request.')
finally:
    try:
        os.remove(trigger)
    except OSError:
        pass

if len(raw) > MAX_TRIGGER_BYTES:
    fail('Backup request is too large.')
try:
    data = json.loads(raw.decode('utf-8'))
except Exception:
    fail('Backup request is not valid JSON.')
if not isinstance(data, dict):
    fail('Backup request has the wrong format.')

action = data.get('action')

if action == 'create':
    selections = data.get('selections')
    if not isinstance(selections, list) or not selections:
        fail('No items selected for backup.')
    sources = []
    for key in selections:
        if not isinstance(key, str) or key not in BACKUP_DIRS:
            fail('Unknown backup item requested.')
        path = os.path.join(vault, BACKUP_DIRS[key])
        if path not in sources:
            sources.append(path)

    # Leave out folders that don't exist yet. A new vault has no settings/
    # until a setting is saved, and 7z exits 1 ("WARNING: No more files")
    # for a missing input path, which failed the whole backup.
    sources = [p for p in sources if os.path.isdir(p)]
    if not sources:
        fail('Nothing to back up yet: the selected items are empty.')

    password = data.get('password')
    if not isinstance(password, str) or not password or '\x00' in password:
        fail('Encryption password is required.')

    # A Weak backup password is refused here too, not only by the app's
    # bar (PASSPHRASE_STRENGTH_DESIGN.md). The checker reads it on stdin.
    # If the checker can't run (it can't fail on a correct build), the
    # backup goes ahead, as the app has already rated the password.
    checker = os.environ.get('SAFEKEEP_PWCHECK', '/usr/local/lib/safekeep/safekeep-pwcheck.py')
    try:
        check = subprocess.run(['python3', '-I', checker, 'backup'], input=password.encode('utf-8'),
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60)
        band = json.loads(check.stdout.decode('utf-8')).get('band') if check.returncode == 0 else None
    except Exception:
        band = None
    if band == 'weak':
        fail('This password is too easy to guess for a backup. Choose a stronger one.')

    date_str = data.get('dateStr')
    if not isinstance(date_str, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', date_str):
        fail('Backup request has an invalid date.')

    # The Master Seed item is the whole seeds/ folder: the master seed and
    # the Seed Vault's seeds. "seedVault": false leaves the Seed Vault out
    # (a multisig wallet's keys shouldn't all end up in one backup).
    # Missing means true, as before.
    seed_vault = data.get('seedVault', True)
    if not isinstance(seed_vault, bool):
        fail('Backup request has an invalid Seed Vault choice.')
    excludes = []
    if 'seed' in selections and not seed_vault:
        excludes = ['-xr!seed-vault*.json', '-xr!SEED_VAULT*.json']

    name = 'Safekeep_backup_' + date_str + '.7z'
    # Today's earlier backup is replaced only by a finished one: this one is
    # written beside it first, so a failure never costs both.
    final = os.path.join(usb_target, name)
    out = os.path.join(usb_target, '.' + name + '.part')
    def drop_part():
        # Also what a power cut left behind, on any day.
        for left in os.listdir(usb_target):
            if re.fullmatch(r'\.Safekeep_backup_\d{4}-\d{2}-\d{2}\.7z\.part.*', left):
                os.remove(os.path.join(usb_target, left))
    try:
        drop_part()
    except OSError as e:
        fail('Could not write to the Transfer Drive: ' + e.strerror)

    result = subprocess.run(
        ['7z', 'a', '-t7z', '-m0=lzma2', '-mhe=on', '-p' + password] + excludes + [out] + sources,
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT, text=True, errors='replace')
    password = None
    if result.returncode != 0:
        try:
            drop_part()
        except OSError:
            pass
        if re.search('not enough space|no space left', result.stdout, re.I):
            fail('Not enough room on the Transfer Drive for this backup. Delete something there and try again.'
                 + (' The earlier one from today was kept.' if os.path.exists(final) else ''))
        print(result.stdout)
        sys.exit(result.returncode)
    try:
        with open(out, 'rb') as f:
            os.fsync(f.fileno())
        os.replace(out, final)
    except OSError as e:
        fail('Could not finish the backup file: ' + (e.strerror or 'unknown error'))
    # Remember when this stick last made a backup, for the Dashboard's
    # Health card, even after the .7z is moved off the Transfer Drive.
    # In the vault's top folder, outside every backed-up folder, so
    # restoring an old backup can't bring back an older date.
    try:
        import datetime
        included = [k for k in selections if os.path.isdir(os.path.join(vault, BACKUP_DIRS[k]))]
        rec = {'date': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
               'filename': name, 'items': included}
        rec_path = os.path.join(vault, '.last-backup.json')
        with open(rec_path + '.tmp', 'w') as f:
            json.dump(rec, f)
        os.replace(rec_path + '.tmp', rec_path)
        # And a fingerprint of what was backed up, so the dashboard can
        # tell what changed since (safekeep-backup-state.py).
        helper = '/usr/local/lib/safekeep/safekeep-backup-state.py'
        if os.path.isfile(helper):
            subprocess.run(['python3', '-I', helper, 'snapshot', vault]
                           + [k if k != 'seed' or seed_vault else 'seed-only' for k in included],
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, timeout=600)
            subprocess.run(['python3', '-I', helper, 'compare', vault],
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, timeout=600)
    except Exception as e:
        print('last-backup record not written: ' + str(e), file=sys.stderr)
    print('RELIQUARY_FILE=' + name)

elif action == 'export-file':
    name = data.get('filename')
    if (not isinstance(name, str) or not name or len(name) > 200
            or name.startswith('.') or '..' in name
            or any(c in name for c in '/\\"')
            or any(ord(c) < 32 or ord(c) == 127 for c in name)):
        fail('Export filename is not allowed.')

    b64 = data.get('content_b64')
    if not isinstance(b64, str):
        fail('Export request has no content.')
    try:
        content = base64.b64decode(b64, validate=True)
    except Exception:
        fail('Export content is not valid.')

    dest = os.path.join(usb_target, name)
    try:
        fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o644)
        with os.fdopen(fd, 'wb') as f:
            f.write(content)
    except OSError as e:
        fail('Could not write the export file: ' + e.strerror)
    print('RELIQUARY_FILE=' + name)

else:
    fail('Unknown request type.')
RELIQUARY_PY
)
                EXIT_CODE=$?

                if [ $EXIT_CODE -eq 0 ]; then
                    # Extract the actual filename from the RELIQUARY_FILE= output line
                    ACTUAL_FILE=$(echo "$OUTPUT" | grep '^RELIQUARY_FILE=' | head -1 | cut -d= -f2)
                    if [ -z "$ACTUAL_FILE" ]; then
                        ACTUAL_FILE="unknown"
                    fi

                    # Verify the file actually exists on the USB drive
                    if [ -f "$USB_TARGET/$ACTUAL_FILE" ]; then
                        FILESIZE=$(stat -c%s "$USB_TARGET/$ACTUAL_FILE" 2>/dev/null || echo "0")
                        _rlq_result "$RELIQUARY_RESULT" "$RLQ_ID" "{\"ok\":true,\"filename\":\"$ACTUAL_FILE\",\"size\":$FILESIZE,\"path\":\"$USB_TARGET\"}"
                        echo ".7z Backup Watcher: SUCCESS — $USB_TARGET/$ACTUAL_FILE ($FILESIZE bytes)"
                        # Regenerate the archive index so the newly-created
                        # file (backup .7z OR hardware-wallet .json export)
                        # shows up in the Archive UI's list on the next
                        # refresh — without needing a full reboot.
                        if type regenerate_backups_index >/dev/null 2>&1; then
                            regenerate_backups_index "$USB_TARGET"
                            echo ".7z Backup Watcher: archive index refreshed for $USB_TARGET"
                        fi
                    else
                        _rlq_fail "$RELIQUARY_RESULT" "$RLQ_ID" "7z reported success but file not found at $USB_TARGET/$ACTUAL_FILE"
                        echo ".7z Backup Watcher: FAILED — file missing after 7z success"
                    fi
                else
                    # Sanitize output for JSON (escape quotes and newlines)
                    SAFE_OUTPUT=$(echo "$OUTPUT" | head -5 | tr '\n' ' ' | cut -c1-200)
                    _rlq_fail "$RELIQUARY_RESULT" "$RLQ_ID" "7z exited with code $EXIT_CODE: $SAFE_OUTPUT"
                    echo ".7z Backup Watcher: FAILED — 7z exit code $EXIT_CODE"
                fi

                # The helper deleted the trigger when it read it. Only if it
                # couldn't: a trigger with another id is the next request.
                [ -f "$RELIQUARY_TRIGGER" ] && [ "$(_rlq_id "$RELIQUARY_TRIGGER")" = "$RLQ_ID" ] && rm -f "$RELIQUARY_TRIGGER"

                _rlq_wait_ack "$RELIQUARY_RESULT" "$RELIQUARY_ACK" "$RLQ_ID" "$RELIQUARY_TRIGGER" \
                    && echo ".7z Backup Watcher: cleanup complete (ACK received)"
            fi
            sleep 1
        done
    ) &
    RELIQUARY_WATCHER_PID=$!
    echo ".7z backup watcher daemon started (PID $RELIQUARY_WATCHER_PID)"

    # -------------------------------------------------------------------
    # COLDCARD WATCHER DAEMON — USB SIGNING WITH A PAIRED COLDCARD
    # -------------------------------------------------------------------
    # The web app asks for Coldcard actions by downloading a REQUEST file
    # into Chromium's download folder ($CHROMIUM_DOWNLOAD_DIR: the vault's
    # seeds/ normally, the RAM signal dir in a temporary session):
    #   COLDCARD_REQUEST.json
    #     { "action": "detect" | "pair" | "unpair" | "sign" | "xpub" | "backup"
    #                 | "passphrase" | "seed", "request_id": ... }
    #   ("backup" returns the Coldcard's own encrypted backup.7z; the user
    #    sees its password and confirms on the Coldcard. "passphrase" sends
    #    a BIP-39 passphrase typed in SafeKeep; the Coldcard switches to that
    #    wallet only if the user presses OK on it. The helper overwrites the
    #    request before deleting it and never writes the passphrase out.
    #    "seed" loads 12/18/24 words on the Coldcard as a temporary seed, to
    #    keep in its Seed Vault: never its main seed; confirmed on its screen.)
    # The helper (/usr/local/lib/safekeep/safekeep-coldcard.py, run with the
    # pinned ckcc-protocol install in /opt/safekeep-ckcc) treats the request
    # as untrusted data, deletes it on read, validates every field, and only
    # signs with the PAIRED Coldcard. The pairing is stored by the helper:
    #   normal boot    : $VAULT_MOUNT/settings/coldcard-pairing.json
    #   temporary boot : $SIGNAL_DIR/coldcard-pairing.json (RAM, this session)
    # The RESULT always goes to RAM ($SIGNAL_DIR/COLDCARD_RESULT.json), so a
    # signed transaction never lands on the stick. The app reads it, then
    # downloads COLDCARD_ACK.json (into the download folder).
    # Nothing here runs a shell command taken from the request, and there
    # is no network code: signing needs approval on the Coldcard's screen.
    COLDCARD_REQUEST="$CHROMIUM_DOWNLOAD_DIR/COLDCARD_REQUEST.json"
    COLDCARD_RESULT="$SIGNAL_DIR/COLDCARD_RESULT.json"
    COLDCARD_ACK="$CHROMIUM_DOWNLOAD_DIR/COLDCARD_ACK.json"
    if [ "$EPHEMERAL_MODE" = "1" ]; then
        COLDCARD_PAIRING="$SIGNAL_DIR/coldcard-pairing.json"
    else
        COLDCARD_PAIRING="$VAULT_MOUNT/settings/coldcard-pairing.json"
    fi
    rm -f "$COLDCARD_REQUEST" "$COLDCARD_RESULT" "$COLDCARD_ACK" 2>/dev/null
    COLDCARD_PY="/opt/safekeep-ckcc/bin/python3"
    COLDCARD_HELPER="/usr/local/lib/safekeep/safekeep-coldcard.py"

    (
        while true; do
            if [ -f "$COLDCARD_REQUEST" ]; then
                echo "Coldcard Watcher: request detected"
                # Chromium names a download "X (1).json" if X.json still
                # exists, so clear numbered leftovers of both protocol files.
                rm -f "$COLDCARD_RESULT" "$CHROMIUM_DOWNLOAD_DIR"/COLDCARD_ACK*.json \
                      "$CHROMIUM_DOWNLOAD_DIR"/COLDCARD_REQUEST\ \(*\).json 2>/dev/null
                if [ -x "$COLDCARD_PY" ] && [ -f "$COLDCARD_HELPER" ]; then
                    SAFEKEEP_CC_PAIRING="$COLDCARD_PAIRING" PYTHONDONTWRITEBYTECODE=1 \
                        "$COLDCARD_PY" "$COLDCARD_HELPER" "$COLDCARD_REQUEST" "$COLDCARD_RESULT" 2>>/tmp/safekeep-coldcard.log
                    echo "Coldcard Watcher: helper finished (exit $?)"
                else
                    echo '{"ok":false,"status":"not_installed","error":"Coldcard support is not installed on this SafeKeep build."}' > "$COLDCARD_RESULT"
                    echo "Coldcard Watcher: FAILED — helper or library not installed"
                fi
                rm -f "$COLDCARD_REQUEST"
                if [ ! -f "$COLDCARD_RESULT" ]; then
                    echo '{"ok":false,"status":"error","error":"The Coldcard helper stopped unexpectedly."}' > "$COLDCARD_RESULT"
                fi

                ACK_WAIT=0
                while [ $ACK_WAIT -lt 120 ]; do
                    if compgen -G "$CHROMIUM_DOWNLOAD_DIR/COLDCARD_ACK*.json" > /dev/null; then
                        echo "Coldcard Watcher: cleanup complete (ACK received)"
                        break
                    fi
                    # A new request means the app already read this result
                    # (it only sends one request at a time): don't make it wait.
                    if [ -f "$COLDCARD_REQUEST" ]; then
                        echo "Coldcard Watcher: new request arrived (previous result read)"
                        break
                    fi
                    sleep 1
                    ACK_WAIT=$((ACK_WAIT + 1))
                done
                rm -f "$CHROMIUM_DOWNLOAD_DIR"/COLDCARD_ACK*.json "$COLDCARD_RESULT" 2>/dev/null
            fi
            sleep 1
        done
    ) &
    COLDCARD_WATCHER_PID=$!
    echo "Coldcard watcher daemon started (PID $COLDCARD_WATCHER_PID)"

    # -------------------------------------------------------------------
    # FLASH DRIVE WATCHER — CARRY TRANSACTIONS ON A SECOND FLASH DRIVE
    # -------------------------------------------------------------------
    # SIGNING_DRIVE_DESIGN.md. Every 2 s, if the computer's USB disks
    # changed, safekeep-flash-drive.py finds a plain FAT32/exFAT flash
    # drive (never a SafeKeep drive), mounts it read-only and lists its
    # transactions in /tmp/safekeep-signals/flash-drive.json for the PSBT
    # Signer; an unplugged drive is unmounted. The app asks for a file, or
    # to save a signed one, with FLASH_REQUEST.json (data only: an action,
    # a file name, the signed PSBT); the answer is FLASH_RESULT.json in the
    # signal folder, acknowledged with FLASH_ACK.json. It never touches the
    # vault, so it also runs in a Temporary Session (requests then arrive in
    # the RAM signal folder, Chromium's download folder there). It stops
    # when the vault is locked (normal boot) or the session ends.
    FLASH_HELPER="/usr/local/lib/safekeep/safekeep-flash-drive.py"
    FLASH_STATE="/tmp/safekeep-signals/flash-drive.json"
    FLASH_REQUEST="$CHROMIUM_DOWNLOAD_DIR/FLASH_REQUEST.json"
    FLASH_RESULT="/tmp/safekeep-signals/FLASH_RESULT.json"
    rm -f "$CHROMIUM_DOWNLOAD_DIR"/FLASH_REQUEST*.json "$CHROMIUM_DOWNLOAD_DIR"/FLASH_ACK*.json "$FLASH_RESULT" 2>/dev/null
    if [ -f "$FLASH_HELPER" ]; then
        mkdir -p /tmp/safekeep-signals
        echo '{"present": false}' > "$FLASH_STATE"
        (
            FLASH_SEEN=""
            FLASH_SETTLE=0
            while [ "$EPHEMERAL_MODE" = "1" ] || mountpoint -q "$VAULT_MOUNT" 2>/dev/null; do
                # The computer's disks now; a change means a drive came or
                # went. A new drive's file system can take a few seconds to
                # be recognized, so look again for 10 s after a change, and
                # every 30 s anyway.
                FLASH_NOW="$(ls /sys/block 2>/dev/null | tr '\n' ' ') $(date +%s | awk '{print int($1/30)}')"
                if [ "$FLASH_NOW" != "$FLASH_SEEN" ]; then
                    FLASH_SEEN="$FLASH_NOW"
                    FLASH_SETTLE=5
                fi
                if [ "$FLASH_SETTLE" -gt 0 ]; then
                    FLASH_SETTLE=$((FLASH_SETTLE - 1))
                    python3 -I "$FLASH_HELPER" scan "$FLASH_STATE" 2>>/tmp/safekeep-flash.log || true
                fi
                if [ -f "$FLASH_REQUEST" ]; then
                    rm -f "$FLASH_RESULT" "$CHROMIUM_DOWNLOAD_DIR"/FLASH_ACK*.json "$CHROMIUM_DOWNLOAD_DIR"/FLASH_REQUEST\ \(*\).json 2>/dev/null
                    python3 -I "$FLASH_HELPER" request "$FLASH_REQUEST" "$FLASH_RESULT" 2>>/tmp/safekeep-flash.log || true
                    rm -f "$FLASH_REQUEST"
                    [ -f "$FLASH_RESULT" ] || echo '{"ok":false,"error":"The flash drive helper stopped unexpectedly."}' > "$FLASH_RESULT"
                    # After a save the drive is ejected: show it at once.
                    python3 -I "$FLASH_HELPER" scan "$FLASH_STATE" 2>>/tmp/safekeep-flash.log || true
                    FLASH_SEEN="$(ls /sys/block 2>/dev/null | tr '\n' ' ') $(date +%s | awk '{print int($1/30)}')"
                    FLASH_WAIT=0
                    while [ $FLASH_WAIT -lt 60 ]; do
                        compgen -G "$CHROMIUM_DOWNLOAD_DIR/FLASH_ACK*.json" > /dev/null && break
                        [ -f "$FLASH_REQUEST" ] && break
                        sleep 1
                        FLASH_WAIT=$((FLASH_WAIT + 1))
                    done
                    rm -f "$CHROMIUM_DOWNLOAD_DIR"/FLASH_ACK*.json "$FLASH_RESULT" 2>/dev/null
                fi
                sleep 2
            done
            umount -l /run/safekeep-flash 2>/dev/null || true
            echo '{"present": false}' > "$FLASH_STATE"
        ) &
        echo "Flash drive watcher started (PID $!)"
    fi

    # -------------------------------------------------------------------
    # SETTINGS WATCHER — KEEP DEVICE OPTIONS IN THE VAULT
    # -------------------------------------------------------------------
    # The browser profile is in RAM, so Device Options (theme, UI scale,
    # sound, idle timers) would reset every boot. When one changes, the app
    # downloads DEVICE_SETTINGS.json into the vault's seeds/ folder. This
    # watcher treats it as untrusted data: it keeps only the four known
    # keys, string values of at most 1 KB, from a file of at most 8 KB, and
    # writes the result atomically to
    #   $VAULT_MOUNT/settings/device-settings.json
    # which boot.html reads at the next boot. Nothing from the file is
    # executed. Normal boots only: a temporary session never touches the
    # vault, so its request files are just deleted.
    DEVICE_SETTINGS_SAVED="$VAULT_MOUNT/settings/device-settings.json"
    rm -f "$CHROMIUM_DOWNLOAD_DIR"/DEVICE_SETTINGS*.json 2>/dev/null
    (
        while true; do
            if compgen -G "$CHROMIUM_DOWNLOAD_DIR/DEVICE_SETTINGS*.json" > /dev/null; then
                sleep 1
                mapfile -t DS_FILES < <(ls -t "$CHROMIUM_DOWNLOAD_DIR"/DEVICE_SETTINGS*.json 2>/dev/null)
                if [ "${#DS_FILES[@]}" -gt 0 ] && [ "$EPHEMERAL_MODE" != "1" ]; then
                    mkdir -p "$VAULT_MOUNT/settings" && chmod 700 "$VAULT_MOUNT/settings"
                    if python3 -I - "${DS_FILES[0]}" "$DEVICE_SETTINGS_SAVED.tmp" "$DATA_MOUNT/auto-off-minutes.tmp" <<'DSPYEOF'
import json, sys
ALLOWED = ('safekeepTheme', 'safekeepUiScale', 'safekeepUiAudio', 'safekeepIdleTimers', 'safekeepSeedQrSize', 'safekeepBrightness', 'safekeepSeedQrPrint', 'safekeepPsbtWallet', 'safekeepBackupPause')
src, dst, auto_off_dst = sys.argv[1], sys.argv[2], sys.argv[3]
with open(src, 'rb') as f:
    raw = f.read(8193)
if len(raw) > 8192:
    sys.exit('file too large')
data = json.loads(raw.decode('utf-8'))
settings = data.get('settings') if isinstance(data, dict) else None
if not isinstance(settings, dict):
    sys.exit('no settings object')
out = {k: v for k, v in settings.items()
       if k in ALLOWED and isinstance(v, str) and len(v) <= 1024}
with open(dst, 'w', encoding='utf-8') as f:
    json.dump({'version': 1, 'settings': out}, f)
# Auto-Off minutes, as a plain number OUTSIDE the vault, so the unlock
# prompt can time out while the vault is still locked (it's just a timer
# value). Written only when the setting is present and valid.
try:
    timers = json.loads(out.get('safekeepIdleTimers', ''))
    minutes = timers.get('autoOffMinutes') if isinstance(timers, dict) else None
    if isinstance(minutes, int) and not isinstance(minutes, bool) and 0 <= minutes <= 240:
        with open(auto_off_dst, 'w', encoding='ascii') as f:
            f.write('%d\n' % minutes)
except (ValueError, OSError):
    pass
DSPYEOF
                    then
                        chmod 600 "$DEVICE_SETTINGS_SAVED.tmp" 2>/dev/null
                        mv -f "$DEVICE_SETTINGS_SAVED.tmp" "$DEVICE_SETTINGS_SAVED" && sync
                        if [ -f "$DATA_MOUNT/auto-off-minutes.tmp" ]; then
                            chmod 644 "$DATA_MOUNT/auto-off-minutes.tmp" 2>/dev/null
                            mv -f "$DATA_MOUNT/auto-off-minutes.tmp" "$DATA_MOUNT/auto-off-minutes" && sync
                        fi
                        echo "Settings Watcher: Device Options saved to vault"
                    else
                        rm -f "$DEVICE_SETTINGS_SAVED.tmp" 2>/dev/null
                        echo "Settings Watcher: rejected an invalid settings file"
                    fi
                fi
                rm -f "${DS_FILES[@]}" 2>/dev/null
            fi
            sleep 1
        done
    ) &
    SETTINGS_WATCHER_PID=$!
    echo "Settings watcher daemon started (PID $SETTINGS_WATCHER_PID)"

    # -------------------------------------------------------------------
    # WALLETS WATCHER — KEEP SAVED WALLETS IN THE VAULT
    # -------------------------------------------------------------------
    # The Output Descriptor tool saves wallets (a name and a watch-only
    # output descriptor each) so the PSBT Signer can check transactions
    # against them. On every change the app downloads the whole list as
    # SAVED_WALLETS.json into the vault's seeds/ folder. Same rules as the
    # Settings Watcher: the file is untrusted data, nothing in it is run.
    # It is accepted only if it is at most 256 KB with at most 50 wallets,
    # each a name of 1-64 printable characters and a descriptor of at most
    # 4 KB of printable ASCII that holds no private key (xprv or WIF), and
    # is written atomically to
    #   $VAULT_MOUNT/settings/saved-wallets.json
    # Living in settings/, it is covered by Encrypted Backup ("Application
    # Settings"), restore and factory reset. Normal boots only.
    SAVED_WALLETS_STORED="$VAULT_MOUNT/settings/saved-wallets.json"
    rm -f "$CHROMIUM_DOWNLOAD_DIR"/SAVED_WALLETS*.json 2>/dev/null
    (
        while true; do
            if compgen -G "$CHROMIUM_DOWNLOAD_DIR/SAVED_WALLETS*.json" > /dev/null; then
                sleep 1
                mapfile -t SW_FILES < <(ls -t "$CHROMIUM_DOWNLOAD_DIR"/SAVED_WALLETS*.json 2>/dev/null)
                if [ "${#SW_FILES[@]}" -gt 0 ] && [ "$EPHEMERAL_MODE" != "1" ]; then
                    mkdir -p "$VAULT_MOUNT/settings" && chmod 700 "$VAULT_MOUNT/settings"
                    if python3 -I - "${SW_FILES[0]}" "$SAVED_WALLETS_STORED.tmp" <<'SWPYEOF'
import hashlib, json, re, sys
src, dst = sys.argv[1], sys.argv[2]
MAX_BYTES, MAX_WALLETS = 262144, 50
B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
def b58check(s):
    n = 0
    for c in s:
        n = n * 58 + B58.index(c)
    raw = n.to_bytes((n.bit_length() + 7) // 8, 'big')
    raw = b'\0' * (len(s) - len(s.lstrip('1'))) + raw
    body, check = raw[:-4], raw[-4:]
    if hashlib.sha256(hashlib.sha256(body).digest()).digest()[:4] != check:
        raise ValueError('bad checksum')
    return body
def has_private_key(text):
    if re.search(r'\b[xtyzuvYZUV]prv[1-9A-HJ-NP-Za-km-z]{20,}', text):
        return True
    for tok in re.findall(r'\b[5KLc9][1-9A-HJ-NP-Za-km-z]{50,51}\b', text):
        try:
            p = b58check(tok)
        except ValueError:
            continue
        if (len(p) == 33 or (len(p) == 34 and p[33] == 1)) and p[0] in (0x80, 0xEF):
            return True
    return False
with open(src, 'rb') as f:
    raw = f.read(MAX_BYTES + 1)
if len(raw) > MAX_BYTES:
    sys.exit('file too large')
data = json.loads(raw.decode('utf-8'))
wallets = data.get('wallets') if isinstance(data, dict) else None
if not isinstance(wallets, list) or len(wallets) > MAX_WALLETS:
    sys.exit('no valid wallet list')
out = []
for w in wallets:
    if not isinstance(w, dict):
        sys.exit('bad wallet entry')
    name, desc, added = w.get('name'), w.get('descriptor'), w.get('added', '')
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 64 \
            or re.search(r'[\x00-\x1f\x7f]', name):
        sys.exit('bad wallet name')
    if not isinstance(desc, str) or not desc or len(desc) > 4096 \
            or not re.fullmatch(r'[\x20-\x7e]+', desc) or re.search(r'["\\]', desc):
        sys.exit('bad descriptor')
    if has_private_key(desc):
        sys.exit('descriptor holds a private key')
    out.append({'name': name.strip(), 'descriptor': desc,
                'added': added[:40] if isinstance(added, str) else ''})
with open(dst, 'w', encoding='utf-8') as f:
    json.dump({'version': 1, 'wallets': out}, f)
SWPYEOF
                    then
                        chmod 600 "$SAVED_WALLETS_STORED.tmp" 2>/dev/null
                        mv -f "$SAVED_WALLETS_STORED.tmp" "$SAVED_WALLETS_STORED" && { _skb_vault_files; sync; }
                        echo "Wallets Watcher: saved wallets stored in vault"
                    else
                        rm -f "$SAVED_WALLETS_STORED.tmp" 2>/dev/null
                        echo "Wallets Watcher: rejected an invalid wallets file"
                    fi
                fi
                rm -f "${SW_FILES[@]}" 2>/dev/null
            fi
            sleep 1
        done
    ) &
    WALLETS_WATCHER_PID=$!
    echo "Wallets watcher daemon started (PID $WALLETS_WATCHER_PID)"

    # -------------------------------------------------------------------
    # SEED VAULT WATCHER — MORE SEEDS BESIDE THE MASTER SEED
    # -------------------------------------------------------------------
    # Seed Management → Seed Vault keeps other seeds (a family member's
    # wallet, a second multisig key, an old wallet) in the vault, next to
    # the master seed, to switch to from the Dashboard. On every change the
    # app downloads the whole list as SEED_VAULT.json into seeds/. It is
    # untrusted data and nothing in it is run. It is accepted only if it is
    # at most 64 KB with at most 20 seeds, each a name of 1-40 printable
    # characters, 12/15/18/21/24 lowercase words, an 8-hex fingerprint and
    # an optional date; the app checks the words' checksum. It is written
    # atomically, mode 600, to
    #   $VAULT_MOUNT/seeds/seed-vault.json
    # beside master-seed.json, so Encrypted Backup's seed option, restore and
    # factory reset cover it. A flash drive set not to keep the seed (Seed
    # Storage Watcher) keeps no stored seeds either: the request is refused
    # and the file is removed. An empty list removes the file. Normal boots
    # only.
    SEED_VAULT_STORED="$VAULT_MOUNT/seeds/seed-vault.json"
    rm -f "$CHROMIUM_DOWNLOAD_DIR"/SEED_VAULT*.json 2>/dev/null
    (
        while true; do
            if compgen -G "$CHROMIUM_DOWNLOAD_DIR/SEED_VAULT*.json" > /dev/null; then
                sleep 1
                mapfile -t SV_FILES < <(ls -t "$CHROMIUM_DOWNLOAD_DIR"/SEED_VAULT*.json 2>/dev/null)
                if [ "${#SV_FILES[@]}" -gt 0 ] && [ "$EPHEMERAL_MODE" != "1" ]; then
                    if [ -f "$VAULT_MOUNT/settings/seed-storage.json" ] \
                        && grep -q '"keepSeed": *false' "$VAULT_MOUNT/settings/seed-storage.json" 2>/dev/null; then
                        echo "Seed Vault Watcher: this flash drive doesn't keep seeds; request refused"
                    elif python3 -I - "${SV_FILES[0]}" "$SEED_VAULT_STORED.tmp" <<'SVPYEOF'
import json, re, sys
src, dst = sys.argv[1], sys.argv[2]
MAX_BYTES, MAX_SEEDS = 65536, 20
with open(src, 'rb') as f:
    raw = f.read(MAX_BYTES + 1)
if len(raw) > MAX_BYTES:
    sys.exit('file too large')
data = json.loads(raw.decode('utf-8'))
seeds = data.get('seeds') if isinstance(data, dict) else None
if not isinstance(seeds, list) or len(seeds) > MAX_SEEDS:
    sys.exit('no valid seed list')
out, names, mnemonics = [], set(), set()
for e in seeds:
    if not isinstance(e, dict):
        sys.exit('bad seed entry')
    name, words, fp, added = e.get('name'), e.get('mnemonic'), e.get('fingerprint'), e.get('added', '')
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 40 \
            or re.search(r'[\x00-\x1f\x7f]', name):
        sys.exit('bad seed name')
    if not isinstance(words, str) or not re.fullmatch(r'[a-z]{3,8}( [a-z]{3,8}){11,23}', words) \
            or len(words.split(' ')) not in (12, 15, 18, 21, 24):
        sys.exit('bad seed words')
    if not isinstance(fp, str) or not re.fullmatch(r'[0-9A-Fa-f]{8}', fp):
        sys.exit('bad fingerprint')
    key = name.strip().lower()
    if key in names or words in mnemonics:
        sys.exit('duplicate seed')
    names.add(key); mnemonics.add(words)
    out.append({'name': name.strip(), 'mnemonic': words, 'fingerprint': fp.upper(),
                'added': added[:40] if isinstance(added, str) else ''})
if not out:
    print('EMPTY')
    sys.exit(0)
with open(dst, 'w', encoding='utf-8') as f:
    json.dump({'version': 1, 'seeds': out}, f)
SVPYEOF
                    then
                        if [ -f "$SEED_VAULT_STORED.tmp" ]; then
                            chmod 600 "$SEED_VAULT_STORED.tmp" 2>/dev/null
                            mv -f "$SEED_VAULT_STORED.tmp" "$SEED_VAULT_STORED" && { _skb_vault_files; sync; }
                            echo "Seed Vault Watcher: stored seeds saved in vault"
                        else
                            if [ -f "$SEED_VAULT_STORED" ]; then
                                shred -u -n 1 -z "$SEED_VAULT_STORED" 2>/dev/null || rm -f "$SEED_VAULT_STORED"
                                _skb_vault_files
                                sync
                            fi
                            echo "Seed Vault Watcher: no stored seeds left; file removed"
                        fi
                    else
                        rm -f "$SEED_VAULT_STORED.tmp" 2>/dev/null
                        echo "Seed Vault Watcher: rejected an invalid seed list"
                    fi
                fi
                for _svf in "${SV_FILES[@]}"; do
                    shred -u -n 1 -z "$_svf" 2>/dev/null || rm -f "$_svf"
                done
            fi
            sleep 1
        done
    ) &
    SEED_VAULT_WATCHER_PID=$!
    echo "Seed Vault watcher daemon started (PID $SEED_VAULT_WATCHER_PID)"

    # -------------------------------------------------------------------
    # RECEIVE WATCHER — REMEMBER THE LAST ADDRESS SHOWN, PER WALLET
    # -------------------------------------------------------------------
    # "Show an address" offers the next receive address after the last one
    # it showed for that wallet (SafeKeep is offline and can't see which
    # addresses received money). The app downloads the whole map as
    # RECEIVE_INDEX.json into seeds/. Untrusted data, nothing in it is run:
    # accepted only as { "wallets": { id: n } } with at most 200 ids of
    # 4-80 characters [A-Za-z0-9:_-] and n an integer 0..2147483647, then
    # written atomically to
    #   $VAULT_MOUNT/settings/receive-index.json
    # (in settings/, so Encrypted Backup and restore carry it). Ids hold no
    # keys: a fingerprint plus script type, or a descriptor checksum.
    # Normal boots only.
    RECEIVE_INDEX_STORED="$VAULT_MOUNT/settings/receive-index.json"
    rm -f "$CHROMIUM_DOWNLOAD_DIR"/RECEIVE_INDEX*.json 2>/dev/null
    (
        while true; do
            if compgen -G "$CHROMIUM_DOWNLOAD_DIR/RECEIVE_INDEX*.json" > /dev/null; then
                sleep 1
                mapfile -t RI_FILES < <(ls -t "$CHROMIUM_DOWNLOAD_DIR"/RECEIVE_INDEX*.json 2>/dev/null)
                if [ "${#RI_FILES[@]}" -gt 0 ] && [ "$EPHEMERAL_MODE" != "1" ]; then
                    mkdir -p "$VAULT_MOUNT/settings" && chmod 700 "$VAULT_MOUNT/settings"
                    if python3 -I - "${RI_FILES[0]}" "$RECEIVE_INDEX_STORED.tmp" <<'RIPYEOF'
import json, re, sys
src, dst = sys.argv[1], sys.argv[2]
with open(src, 'rb') as f:
    raw = f.read(32769)
if len(raw) > 32768:
    sys.exit('file too large')
data = json.loads(raw.decode('utf-8'))
w = data.get('wallets') if isinstance(data, dict) else None
if not isinstance(w, dict) or len(w) > 200:
    sys.exit('no valid map')
out = {}
for k, v in w.items():
    if not isinstance(k, str) or not re.fullmatch(r'[A-Za-z0-9:_-]{4,80}', k):
        sys.exit('bad id')
    if not isinstance(v, int) or isinstance(v, bool) or not 0 <= v <= 2147483647:
        sys.exit('bad index')
    out[k] = v
with open(dst, 'w', encoding='utf-8') as f:
    json.dump({'version': 1, 'wallets': out}, f)
RIPYEOF
                    then
                        chmod 600 "$RECEIVE_INDEX_STORED.tmp" 2>/dev/null
                        mv -f "$RECEIVE_INDEX_STORED.tmp" "$RECEIVE_INDEX_STORED" && sync
                        echo "Receive Watcher: address positions stored in vault"
                    else
                        rm -f "$RECEIVE_INDEX_STORED.tmp" 2>/dev/null
                        echo "Receive Watcher: rejected an invalid file"
                    fi
                fi
                rm -f "${RI_FILES[@]}" 2>/dev/null
            fi
            sleep 1
        done
    ) &
    RECEIVE_WATCHER_PID=$!
    echo "Receive watcher daemon started (PID $RECEIVE_WATCHER_PID)"

    # -------------------------------------------------------------------
    # SIGNATURE HISTORY WATCHER (NONCE_CHECK_DESIGN.md)
    # -------------------------------------------------------------------
    # The PSBT Signer checks that no key reuses a signature nonce, also
    # across transactions. For that it keeps, per signature it has seen,
    # three 16-byte tags (of the key, the nonce and the signed message):
    # never a key, nonce, transaction or amount. The app downloads the whole
    # list as SIG_HISTORY.json into seeds/. Untrusted data, nothing in it is
    # run: accepted only as { "sigs": [[tag, tag, tag], ...] }, at most 5000
    # entries, each tag 32 lowercase hex characters, then written atomically
    # to $VAULT_MOUNT/settings/signature-history.json (in settings/, so
    # Encrypted Backup's Application Settings carry it). Normal boots only.
    SIG_HISTORY_STORED="$VAULT_MOUNT/settings/signature-history.json"
    rm -f "$CHROMIUM_DOWNLOAD_DIR"/SIG_HISTORY*.json 2>/dev/null
    (
        while true; do
            if compgen -G "$CHROMIUM_DOWNLOAD_DIR/SIG_HISTORY*.json" > /dev/null; then
                sleep 1
                mapfile -t SH_FILES < <(ls -t "$CHROMIUM_DOWNLOAD_DIR"/SIG_HISTORY*.json 2>/dev/null)
                if [ "${#SH_FILES[@]}" -gt 0 ] && [ "$EPHEMERAL_MODE" != "1" ]; then
                    mkdir -p "$VAULT_MOUNT/settings" && chmod 700 "$VAULT_MOUNT/settings"
                    if python3 -I - "${SH_FILES[0]}" "$SIG_HISTORY_STORED.tmp" <<'SHPYEOF'
import json, re, sys
src, dst = sys.argv[1], sys.argv[2]
with open(src, 'rb') as f:
    raw = f.read(1048577)
if len(raw) > 1048576:
    sys.exit('file too large')
data = json.loads(raw.decode('utf-8'))
sigs = data.get('sigs') if isinstance(data, dict) else None
if not isinstance(sigs, list) or len(sigs) > 5000:
    sys.exit('no valid list')
tag = re.compile(r'[0-9a-f]{32}')
out = []
for x in sigs:
    if not isinstance(x, list) or len(x) != 3 or not all(isinstance(t, str) and tag.fullmatch(t) for t in x):
        sys.exit('bad entry')
    out.append(x)
with open(dst, 'w', encoding='utf-8') as f:
    json.dump({'version': 1, 'sigs': out}, f)
SHPYEOF
                    then
                        chmod 600 "$SIG_HISTORY_STORED.tmp" 2>/dev/null
                        mv -f "$SIG_HISTORY_STORED.tmp" "$SIG_HISTORY_STORED" && sync
                        echo "Signature History Watcher: stored in vault"
                    else
                        rm -f "$SIG_HISTORY_STORED.tmp" 2>/dev/null
                        echo "Signature History Watcher: rejected an invalid file"
                    fi
                fi
                rm -f "${SH_FILES[@]}" 2>/dev/null
            fi
            sleep 1
        done
    ) &
    SIG_HISTORY_WATCHER_PID=$!
    echo "Signature history watcher daemon started (PID $SIG_HISTORY_WATCHER_PID)"

    # -------------------------------------------------------------------
    # SEED STORAGE WATCHER — A VAULT THAT DOESN'T KEEP THE SEED
    # -------------------------------------------------------------------
    # Device Options → Seed storage can turn off keeping the master seed on
    # this flash drive. The vault still holds the passphrases, saved wallets,
    # notes and settings; the seed is scanned (SeedQR) or typed at each start
    # and stays in RAM. The app downloads SEED_STORAGE.json into seeds/:
    #   { "keepSeed": false }  → write the flag, then delete master-seed*.json
    #   { "keepSeed": true }   → remove the flag (the app then saves the seed)
    # Untrusted data, nothing in it is run: anything but exactly one boolean
    # "keepSeed" is refused. The flag lives at
    #   $VAULT_MOUNT/settings/seed-storage.json   { "version": 1, "keepSeed": false }
    # (in settings/, so Encrypted Backup and restore carry it). While it is
    # set, this loop also deletes any master-seed*.json that appears in
    # seeds/ (a restored backup, an app bug), so the seed can't be stored by
    # mistake. Deleting a file can't erase it from flash memory for certain,
    # but it was only ever inside the encrypted vault. Normal boots only.
    SEED_STORAGE_FLAG="$VAULT_MOUNT/settings/seed-storage.json"
    rm -f "$CHROMIUM_DOWNLOAD_DIR"/SEED_STORAGE*.json 2>/dev/null
    (
        _seed_free() { [ -f "$SEED_STORAGE_FLAG" ] && grep -q '"keepSeed": *false' "$SEED_STORAGE_FLAG" 2>/dev/null; }
        _remove_seed_files() {
            local f removed=0
            for f in "$SEED_DIR"/master-seed*.json "$SEED_DIR"/seed-vault*.json "$SEED_DIR"/SEED_VAULT*.json; do
                [ -f "$f" ] || continue
                shred -u -n 1 -z "$f" 2>/dev/null || rm -f "$f"
                removed=1
            done
            [ "$removed" = 1 ] && sync && echo "Seed Storage Watcher: removed stored seeds from the vault"
            return 0
        }
        while true; do
            if [ "$EPHEMERAL_MODE" != "1" ] && compgen -G "$CHROMIUM_DOWNLOAD_DIR/SEED_STORAGE*.json" > /dev/null; then
                sleep 1
                mapfile -t SS_FILES < <(ls -t "$CHROMIUM_DOWNLOAD_DIR"/SEED_STORAGE*.json 2>/dev/null)
                if [ "${#SS_FILES[@]}" -gt 0 ]; then
                    mkdir -p "$VAULT_MOUNT/settings" && chmod 700 "$VAULT_MOUNT/settings"
                    SS_KEEP=$(python3 -I - "${SS_FILES[0]}" <<'SSPYEOF'
import json, sys
with open(sys.argv[1], 'rb') as f:
    raw = f.read(1025)
if len(raw) > 1024:
    sys.exit('file too large')
data = json.loads(raw.decode('utf-8'))
if not isinstance(data, dict) or set(data) - {'keepSeed', 'version'} or not isinstance(data.get('keepSeed'), bool):
    sys.exit('bad request')
print('true' if data['keepSeed'] else 'false')
SSPYEOF
                    )
                    rm -f "${SS_FILES[@]}" 2>/dev/null
                    if [ "$SS_KEEP" = "false" ]; then
                        printf '{"version": 1, "keepSeed": false}\n' > "$SEED_STORAGE_FLAG.tmp" \
                            && chmod 600 "$SEED_STORAGE_FLAG.tmp" \
                            && mv -f "$SEED_STORAGE_FLAG.tmp" "$SEED_STORAGE_FLAG" && sync \
                            && echo "Seed Storage Watcher: this flash drive no longer keeps the seed"
                        _remove_seed_files
                    elif [ "$SS_KEEP" = "true" ]; then
                        rm -f "$SEED_STORAGE_FLAG" && sync
                        echo "Seed Storage Watcher: this flash drive keeps the seed again"
                    else
                        echo "Seed Storage Watcher: rejected an invalid request"
                    fi
                fi
            fi
            if [ "$EPHEMERAL_MODE" != "1" ] && _seed_free; then
                _remove_seed_files
            fi
            sleep 1
        done
    ) &
    SEED_STORAGE_WATCHER_PID=$!
    echo "Seed storage watcher daemon started (PID $SEED_STORAGE_WATCHER_PID)"

    # -------------------------------------------------------------------
    # TREZOR WATCHER DAEMON — USB SIGNING WITH A PAIRED TREZOR ONE
    # -------------------------------------------------------------------
    # Same pattern as the Coldcard watcher above. The web app downloads
    #   TREZOR_REQUEST.json
    #     { "action": "detect" | "prompt_pin" | "send_pin" | "pair" |
    #                 "unpair" | "sign" | "xpub" | "passphrase_setting" |
    #                 "wipe" | "recover", "request_id": ... }
    # Dialog (passphrase_setting / wipe / recover): while the Trezor waits,
    # the helper writes its question to $SIGNAL_DIR/TREZOR_DIALOG.json (RAM)
    # and reads the answer from TREZOR_REPLY*.json in the download folder
    # (overwritten, then deleted). For "recover" those answers are recovery
    # words: in RAM in a Temporary Session, briefly in the encrypted vault
    # otherwise (where Seed Vault seeds are stored too). SAFEKEEP_TZ_TEMPORARY
    # tells the helper which.
    # into $CHROMIUM_DOWNLOAD_DIR. The helper
    # (/usr/local/lib/safekeep/safekeep-trezor.py, run with the pinned HWI
    # install in /opt/safekeep-hwi) treats it as untrusted data, deletes it
    # on read, validates every field, and only signs with the PAIRED Trezor.
    # PIN entry: "send_pin" carries only grid POSITIONS (1-9), which mean
    # nothing without the shuffle shown on the Trezor's own screen; the
    # helper never logs or echoes them. The pairing is stored by the helper:
    #   normal boot    : $VAULT_MOUNT/settings/trezor-pairing.json
    #   temporary boot : $SIGNAL_DIR/trezor-pairing.json (RAM, this session)
    # The RESULT always goes to RAM ($SIGNAL_DIR/TREZOR_RESULT.json); the app
    # reads it, then downloads TREZOR_ACK.json. Nothing here runs a shell
    # command taken from the request, and there is no network code (the
    # helper also switches off HWI's Trezor-simulator probe).
    TREZOR_REQUEST="$CHROMIUM_DOWNLOAD_DIR/TREZOR_REQUEST.json"
    TREZOR_RESULT="$SIGNAL_DIR/TREZOR_RESULT.json"
    TREZOR_ACK="$CHROMIUM_DOWNLOAD_DIR/TREZOR_ACK.json"
    if [ "$EPHEMERAL_MODE" = "1" ]; then
        TREZOR_PAIRING="$SIGNAL_DIR/trezor-pairing.json"
    else
        TREZOR_PAIRING="$VAULT_MOUNT/settings/trezor-pairing.json"
    fi
    TREZOR_DIALOG="$SIGNAL_DIR/TREZOR_DIALOG.json"
    if [ "$EPHEMERAL_MODE" = "1" ]; then TREZOR_TEMPORARY=1; else TREZOR_TEMPORARY=0; fi
    rm -f "$TREZOR_REQUEST" "$TREZOR_RESULT" "$TREZOR_ACK" "$TREZOR_DIALOG" "$CHROMIUM_DOWNLOAD_DIR"/TREZOR_REPLY*.json 2>/dev/null
    TREZOR_PY="/opt/safekeep-hwi/bin/python3"
    TREZOR_HELPER="/usr/local/lib/safekeep/safekeep-trezor.py"

    (
        while true; do
            if [ -f "$TREZOR_REQUEST" ]; then
                echo "$(date +%T) Trezor Watcher: request detected"
                # Chromium names a download "X (1).json" if X.json still
                # exists, so clear numbered leftovers of both protocol files.
                rm -f "$TREZOR_RESULT" "$CHROMIUM_DOWNLOAD_DIR"/TREZOR_ACK*.json \
                      "$CHROMIUM_DOWNLOAD_DIR"/TREZOR_REQUEST\ \(*\).json 2>/dev/null
                if [ -x "$TREZOR_PY" ] && [ -f "$TREZOR_HELPER" ]; then
                    SAFEKEEP_TZ_PAIRING="$TREZOR_PAIRING" SAFEKEEP_TZ_DIALOG="$TREZOR_DIALOG" \
                    SAFEKEEP_TZ_REPLY_DIR="$CHROMIUM_DOWNLOAD_DIR" SAFEKEEP_TZ_TEMPORARY="$TREZOR_TEMPORARY" \
                    PYTHONDONTWRITEBYTECODE=1 \
                        "$TREZOR_PY" "$TREZOR_HELPER" "$TREZOR_REQUEST" "$TREZOR_RESULT" 2>>/tmp/safekeep-trezor.log
                    TZ_RC=$?
                    echo "$(date +%T) Trezor Watcher: helper finished (exit $TZ_RC)"
                else
                    echo '{"ok":false,"status":"not_installed","error":"Trezor support is not installed on this SafeKeep build."}' > "$TREZOR_RESULT"
                    echo "$(date +%T) Trezor Watcher: FAILED — helper or library not installed"
                fi
                rm -f "$TREZOR_REQUEST" "$TREZOR_DIALOG"
                # Answers left over (e.g. after a cancel) may hold a word: shred them.
                for _tzr in "$CHROMIUM_DOWNLOAD_DIR"/TREZOR_REPLY*.json; do
                    [ -f "$_tzr" ] && { shred -u -n 1 -z "$_tzr" 2>/dev/null || rm -f "$_tzr"; }
                done
                if [ ! -f "$TREZOR_RESULT" ]; then
                    echo '{"ok":false,"status":"error","error":"The Trezor helper stopped unexpectedly."}' > "$TREZOR_RESULT"
                fi

                ACK_WAIT=0
                while [ $ACK_WAIT -lt 120 ]; do
                    if compgen -G "$CHROMIUM_DOWNLOAD_DIR/TREZOR_ACK*.json" > /dev/null; then
                        echo "$(date +%T) Trezor Watcher: cleanup complete (ACK received)"
                        break
                    fi
                    # A new request means the app already read this result
                    # (it only sends one request at a time): don't make it wait.
                    if [ -f "$TREZOR_REQUEST" ]; then
                        echo "$(date +%T) Trezor Watcher: new request arrived (previous result read)"
                        break
                    fi
                    sleep 1
                    ACK_WAIT=$((ACK_WAIT + 1))
                done
                rm -f "$CHROMIUM_DOWNLOAD_DIR"/TREZOR_ACK*.json "$TREZOR_RESULT" 2>/dev/null
            fi
            sleep 1
        done
    ) &
    TREZOR_WATCHER_PID=$!
    echo "Trezor watcher daemon started (PID $TREZOR_WATCHER_PID)"

    # -------------------------------------------------------------------
    # PRINT WATCHER — PRINT ON A USB LASER PRINTER (SEEDQR AND SHEETS)
    # -------------------------------------------------------------------
    # Same request / RAM result / ack pattern as the Trezor watcher above.
    # The web app downloads
    #   PRINT_REQUEST.json  { "action": "detect" | "print" | "page", "request_id": ...,
    #                         print: "modules", "size_mm", "fingerprint", "cut_box", ...
    #                         page: "pages" (a sheet the app laid out: text,
    #                         black rectangles and QR codes, checked piece by
    #                         piece by the helper) }
    # into $CHROMIUM_DOWNLOAD_DIR (the encrypted vault's seeds/ normally, RAM
    # in a temporary session). The helper (/usr/local/lib/safekeep/
    # safekeep-print.py, run with the Python in /opt/safekeep-hwi, which has
    # libusb1) deletes it on read, validates it, draws the page in PCL in
    # memory and writes it to the printer's USB printer interface. There is
    # still no print system and the kernel's printer drivers stay banned
    # (safekeep-harden.sh). The RESULT goes to RAM and holds no seed data.
    PRINT_REQUEST="$CHROMIUM_DOWNLOAD_DIR/PRINT_REQUEST.json"
    PRINT_RESULT="$SIGNAL_DIR/PRINT_RESULT.json"
    PRINT_PY="/opt/safekeep-hwi/bin/python3"
    PRINT_HELPER="/usr/local/lib/safekeep/safekeep-print.py"
    rm -f "$CHROMIUM_DOWNLOAD_DIR"/PRINT_REQUEST*.json "$CHROMIUM_DOWNLOAD_DIR"/PRINT_ACK*.json "$PRINT_RESULT" 2>/dev/null

    (
        while true; do
            if [ -f "$PRINT_REQUEST" ]; then
                echo "$(date +%T) Print Watcher: request detected"
                rm -f "$PRINT_RESULT" "$CHROMIUM_DOWNLOAD_DIR"/PRINT_ACK*.json \
                      "$CHROMIUM_DOWNLOAD_DIR"/PRINT_REQUEST\ \(*\).json 2>/dev/null
                if [ -x "$PRINT_PY" ] && [ -f "$PRINT_HELPER" ]; then
                    PYTHONDONTWRITEBYTECODE=1 "$PRINT_PY" "$PRINT_HELPER" "$PRINT_REQUEST" "$PRINT_RESULT" 2>>/tmp/safekeep-print.log
                    echo "$(date +%T) Print Watcher: helper finished (exit $?)"
                else
                    echo '{"ok":false,"status":"not_installed","error":"Printing is not installed on this SafeKeep build."}' > "$PRINT_RESULT"
                fi
                rm -f "$PRINT_REQUEST"
                if [ ! -f "$PRINT_RESULT" ]; then
                    echo '{"ok":false,"status":"error","error":"The print helper stopped unexpectedly."}' > "$PRINT_RESULT"
                fi
                ACK_WAIT=0
                while [ $ACK_WAIT -lt 60 ]; do
                    compgen -G "$CHROMIUM_DOWNLOAD_DIR/PRINT_ACK*.json" > /dev/null && break
                    [ -f "$PRINT_REQUEST" ] && break
                    sleep 1
                    ACK_WAIT=$((ACK_WAIT + 1))
                done
                rm -f "$CHROMIUM_DOWNLOAD_DIR"/PRINT_ACK*.json "$PRINT_RESULT" 2>/dev/null
            fi
            sleep 1
        done
    ) &
    PRINT_WATCHER_PID=$!
    echo "Print watcher daemon started (PID $PRINT_WATCHER_PID)"

    # -------------------------------------------------------------------
    # UPDATE WATCHER — INSTALL A SIGNED UPDATE INTO THE SPARE OS SLOT
    # -------------------------------------------------------------------
    # Device Options → Update SafeKeep (UPDATER_DESIGN.md). Same request /
    # RAM result / ack pattern as the Trezor watcher:
    #   request : UPDATE_REQUEST.json { "action": "check" | "install",
    #             "request_id", "file", "manifest_sha256" }
    #   result  : $SIGNAL_DIR/UPDATE_RESULT.json (RAM; "working" results
    #             with a percentage while an install runs)
    #   ack     : UPDATE_ACK.json
    # The helper (/usr/local/lib/safekeep/safekeep-update.py) treats the
    # request AND the update file as untrusted: nothing is used until the
    # update's manifest passes gpgv against the maintainer key built into
    # the image, and every OS file matches that signed manifest. It only
    # writes the OS slot that is not running, and refuses in a temporary
    # session. Nothing here runs a command taken from the request or the file.
    UPDATE_REQUEST="$CHROMIUM_DOWNLOAD_DIR/UPDATE_REQUEST.json"
    UPDATE_RESULT="$SIGNAL_DIR/UPDATE_RESULT.json"
    UPDATE_HELPER="/usr/local/lib/safekeep/safekeep-update.py"
    rm -f "$UPDATE_REQUEST" "$UPDATE_RESULT" "$CHROMIUM_DOWNLOAD_DIR"/UPDATE_ACK*.json 2>/dev/null

    (
        while true; do
            if [ -f "$UPDATE_REQUEST" ]; then
                echo "$(date +%T) Update Watcher: request detected"
                rm -f "$UPDATE_RESULT" "$CHROMIUM_DOWNLOAD_DIR"/UPDATE_ACK*.json \
                      "$CHROMIUM_DOWNLOAD_DIR"/UPDATE_REQUEST\ \(*\).json 2>/dev/null
                if [ -f "$UPDATE_HELPER" ]; then
                    SAFEKEEP_TRANSFER="${TRANSFER_MOUNT:-/media/safekeep-transfer}" \
                    SAFEKEEP_EPHEMERAL="$EPHEMERAL_MODE" \
                        python3 -I "$UPDATE_HELPER" "$UPDATE_REQUEST" "$UPDATE_RESULT" 2>>/tmp/safekeep-update.log
                    echo "$(date +%T) Update Watcher: helper finished (exit $?)"
                else
                    echo '{"ok":false,"status":"error","error":"The updater is not installed on this SafeKeep build."}' > "$UPDATE_RESULT"
                fi
                rm -f "$UPDATE_REQUEST"
                [ -f "$UPDATE_RESULT" ] || echo '{"ok":false,"status":"error","error":"The update helper stopped unexpectedly."}' > "$UPDATE_RESULT"

                ACK_WAIT=0
                while [ $ACK_WAIT -lt 120 ]; do
                    if compgen -G "$CHROMIUM_DOWNLOAD_DIR/UPDATE_ACK*.json" > /dev/null; then
                        break
                    fi
                    [ -f "$UPDATE_REQUEST" ] && break
                    sleep 1
                    ACK_WAIT=$((ACK_WAIT + 1))
                done
                rm -f "$CHROMIUM_DOWNLOAD_DIR"/UPDATE_ACK*.json "$UPDATE_RESULT" 2>/dev/null
            fi
            sleep 1
        done
    ) &
    UPDATE_WATCHER_PID=$!
    echo "Update watcher daemon started (PID $UPDATE_WATCHER_PID)"

    # -------------------------------------------------------------------
    # CODEX WATCHER DAEMON — NOTE FILE ROUTING & TRANSFER COPY
    # -------------------------------------------------------------------
    # Chromium's DownloadDirectory points to .safekeep-vault/seeds/, but
    # Codex notes belong in .safekeep-vault/codex/. The _silentDownload()
    # trick writes .html and .meta.json files into seeds/ — this watcher
    # moves them to the encrypted codex/ directory on the LUKS partition.
    #
    # SECURITY: Notes are NEVER copied to the unencrypted transfer drive.
    # They exist only inside the encrypted LUKS vault. To export notes
    # off-device, use The Reliquary's encrypted .7z backup.
    #
    # This replaces frontend File System Access API writes, which caused
    # Chromium's "Allow multiple downloads?" security prompt.
    #
    # Watched: /media/.safekeep-vault/seeds/*.html (note files)
    #          /media/.safekeep-vault/seeds/*.meta.json (sidecars)
    # Routed:  /media/.safekeep-vault/codex/ (vault storage)
    CODEX_DIR="$VAULT_MOUNT/codex"
    PASSPHRASE_DIR="$VAULT_MOUNT/passphrases"
    TWOFA_DIR="$VAULT_MOUNT/twofa"
    DOCUMENTS_DIR="$VAULT_MOUNT/documents"

    (
        while true; do
            ROUTED_FILES=0

            # Deletes first (see _skb_removals above).
            if compgen -G "$SEED_DIR/SKREMOVE-*.skrm" >/dev/null; then
                REMOVED=$(_skb_removals) || REMOVED=0
                ROUTED_FILES=$((ROUTED_FILES + ${REMOVED:-0}))
            fi

            # ── Route Codex .html notes from seeds/ → codex/ ──
            for HTML_FILE in "$SEED_DIR"/*.html; do
                [ -f "$HTML_FILE" ] || continue
                BASENAME=$(basename "$HTML_FILE")

                # Skip system files — only process Codex notes
                case "$BASENAME" in
                    WIPE_*|RELIQUARY_*|RESTORE_*) continue ;;
                esac

                # Ensure codex directory exists
                mkdir -p "$CODEX_DIR" 2>/dev/null

                # Move the .html to the codex dir
                mv "$HTML_FILE" "$CODEX_DIR/$BASENAME" 2>/dev/null
                echo "File Router: routed $BASENAME → codex/"

                # Move the matching .meta.json sidecar if it exists
                SLUG="${BASENAME%.html}"
                META_FILE="$SEED_DIR/${SLUG}.meta.json"
                if [ -f "$META_FILE" ]; then
                    mv "$META_FILE" "$CODEX_DIR/${SLUG}.meta.json" 2>/dev/null
                    echo "File Router: routed ${SLUG}.meta.json → codex/"
                fi

                ROUTED_FILES=$((ROUTED_FILES + 1))

                # SECURITY: No cleartext copy to transfer drive.
                # Notes stay inside the encrypted LUKS vault only.
            done

            # ── Rescue orphaned .meta.json sidecars ──
            # If a .meta.json is in seeds/ but its matching .html is already
            # in codex/ (moved by a previous poll cycle before the sidecar
            # was written), move the orphan to codex/ now.
            for META_ORPHAN in "$SEED_DIR"/*.meta.json; do
                [ -f "$META_ORPHAN" ] || continue
                ORPHAN_BASE=$(basename "$META_ORPHAN")
                ORPHAN_SLUG="${ORPHAN_BASE%.meta.json}"
                # Only rescue if the matching .html already made it to codex/
                if [ -f "$CODEX_DIR/${ORPHAN_SLUG}.html" ]; then
                    mv "$META_ORPHAN" "$CODEX_DIR/$ORPHAN_BASE" 2>/dev/null
                    echo "File Router: rescued orphaned $ORPHAN_BASE → codex/"
                    ROUTED_FILES=$((ROUTED_FILES + 1))
                fi
            done

            # ── Route Cipher .json passphrases from seeds/ → passphrases/ ──
            # Passphrase files are saved via _silentDownload as <slug>.json
            # into seeds/ (Chromium's DownloadDirectory). We identify them by
            # the presence of a "passphrase" key in the JSON, which distinguishes
            # them from system trigger files (RELIQUARY_*, RESTORE_*, etc.).
            for JSON_FILE in "$SEED_DIR"/*.json; do
                [ -f "$JSON_FILE" ] || continue
                BASENAME=$(basename "$JSON_FILE")

                # Skip known system trigger/result/sentinel files
                case "$BASENAME" in
                    master-seed.json|"master-seed ("*|RELIQUARY_*|RESTORE_*|DISPLAY_SLEEP_*|BRIGHTNESS_*|PRINT_*|SEED_VAULT*|seed-vault*|SEED_STORAGE*|COLDCARD_*|TREZOR_*|FLASH_*|.transfer*|.backups*|.vault-sentinel*) continue ;;
                esac

                # Check if this is a passphrase file (contains "passphrase" key).
                # COLDCARD_* / TREZOR_* requests may carry a "passphrase" too
                # (sent to the device, never saved): they are skipped above.
                if grep -q '"passphrase"' "$JSON_FILE" 2>/dev/null; then
                    mkdir -p "$PASSPHRASE_DIR" 2>/dev/null
                    mv "$JSON_FILE" "$PASSPHRASE_DIR/$BASENAME" 2>/dev/null
                    echo "File Router: routed passphrase $BASENAME → passphrases/"
                    ROUTED_FILES=$((ROUTED_FILES + 1))
                fi
            done

            # ── Route 2FA backup from seeds/ → twofa/ ──
            # Tool 16 (2FA Backup) saves a SINGLE aggregate file via
            # _silentDownload. We identify it by CONTENT — the marker key
            # "safekeep-2fa-backup" — over a *.json glob, exactly like the
            # passphrase router above, NOT by a hard-coded filename.
            #
            # Why content-over-filename matters: Chromium's download manager
            # uniquifies a download whose target name already exists in the
            # DownloadDirectory, writing "2fa-backup (1).json", "(2)", etc.
            # That happens whenever a save's read-back races this daemon and
            # the user clicks Save again before the prior file is routed. An
            # exact-filename match silently orphans those suffixed copies in
            # seeds/ — the bug this replaces.
            #
            # Each save is a full superset of prior 2FA state, so when several
            # marker-bearing files are present we keep the NEWEST (by mtime)
            # and consolidate it to the canonical twofa/2fa-backup.json,
            # deleting the older duplicates. mtime selection (not glob/alpha
            # order) is required: Chromium names the FIRST, oldest download
            # "2fa-backup.json", which would sort LAST alphabetically and
            # wrongly win a naive ordering.
            TWOFA_NEWEST=""
            for JSON_FILE in "$SEED_DIR"/*.json; do
                [ -f "$JSON_FILE" ] || continue
                grep -q '"safekeep-2fa-backup"' "$JSON_FILE" 2>/dev/null || continue
                if [ -z "$TWOFA_NEWEST" ] || [ "$JSON_FILE" -nt "$TWOFA_NEWEST" ]; then
                    TWOFA_NEWEST="$JSON_FILE"
                fi
            done
            if [ -n "$TWOFA_NEWEST" ]; then
                # ── Verbose debug (lands in /tmp/safekeep-boot.log) ──
                # All these echoes go to the daemon's stdout, which the boot
                # wrapper (chroot-setup.sh) already redirects to
                # /tmp/safekeep-boot.log — no separate file, no $HOME dependency
                # (the session runs as root with a minimal env). Captures the
                # exact environment + real exit codes of mkdir/mv so any
                # hardware failure point is unambiguous. Read it on the box with:
                #   grep '2FA-ROUTER' /tmp/safekeep-boot.log
                echo "2FA-ROUTER: ===== route attempt $(date '+%Y-%m-%d %H:%M:%S') ====="
                echo "2FA-ROUTER: user=$(id -un) uid=$(id -u)"
                echo "2FA-ROUTER: VAULT_MOUNT $(ls -ld "$VAULT_MOUNT" 2>&1)"
                echo "2FA-ROUTER: SEED_DIR    $(ls -ld "$SEED_DIR" 2>&1)"
                echo "2FA-ROUTER: TWOFA_DIR   $(ls -ld "$TWOFA_DIR" 2>&1)"
                echo "2FA-ROUTER: candidate   $TWOFA_NEWEST"

                # Belt-and-braces: the dir is provisioned at boot, but recreate
                # defensively. Errors go to stdout (the boot log), not /dev/null.
                mkdir -p "$TWOFA_DIR"
                echo "2FA-ROUTER: mkdir exit=$?"

                # Purge older marker-bearing duplicates left by Chromium suffixing.
                for JSON_FILE in "$SEED_DIR"/*.json; do
                    [ -f "$JSON_FILE" ] || continue
                    [ "$JSON_FILE" = "$TWOFA_NEWEST" ] && continue
                    grep -q '"safekeep-2fa-backup"' "$JSON_FILE" 2>/dev/null || continue
                    rm -f "$JSON_FILE" 2>/dev/null
                    echo "2FA-ROUTER: purged duplicate $(basename "$JSON_FILE")"
                done

                mv -f "$TWOFA_NEWEST" "$TWOFA_DIR/2fa-backup.json"
                MV_RC=$?
                echo "2FA-ROUTER: mv exit=$MV_RC"
                if [ "$MV_RC" -eq 0 ]; then
                    echo "2FA-ROUTER: OK -> $(ls -l "$TWOFA_DIR/2fa-backup.json" 2>&1)"
                    echo "File Router: routed $(basename "$TWOFA_NEWEST") → twofa/2fa-backup.json"
                    ROUTED_FILES=$((ROUTED_FILES + 1))
                else
                    echo "2FA-ROUTER: FAILED (mv rc=$MV_RC) — file remains in seeds/"
                fi
            fi

            _skb_vault_files

            # ── Regenerate index files after routing ──
            # The browser reads .codex-index.json and .passphrase-index.json
            # to populate its in-memory stores. These indexes are generated
            # at boot time, but if the user creates notes or passphrases
            # during the session, the on-disk indexes go stale. Regenerate
            # them after every routing cycle that moved files, so a backup
            # taken mid-session will always contain up-to-date indexes.
            if [ $ROUTED_FILES -gt 0 ]; then
                echo "File Router: $ROUTED_FILES file(s) routed — regenerating indexes..."

                _skb_write_indexes
            fi

            # ── Documents: SKDOC-<id>.skmeta/.skbin/.skren/.skdel from
            # seeds/ (DOCUMENTS_DESIGN.md). The helper checks every name
            # against a fixed pattern, moves an import's bytes into
            # documents/ only when their size and SHA-256 match, and
            # rewrites documents/.documents-index.json for the app.
            if compgen -G "$SEED_DIR/SKDOC-*" >/dev/null; then
                python3 -I /usr/local/lib/safekeep/safekeep-documents.py route "$SEED_DIR" "$DOCUMENTS_DIR"
            fi

            sleep 2
        done
    ) &
    CODEX_WATCHER_PID=$!
    echo "Codex watcher daemon started (PID $CODEX_WATCHER_PID)"

    # -------------------------------------------------------------------
    # TRANSFER WATCHER DAEMON — prompt-free Transfer Drive access
    # -------------------------------------------------------------------
    # Replaces the browser's File System Access API for the TRANSFER
    # partition (which forced a folder picker + "Allow this site to edit
    # files?" prompt on every boot). The frontend (shared/transfer-drive.js)
    # talks to this watcher through files only:
    #
    #   state  → $SIGNAL_DIR/xfer/ready.txt   transfer mount path (absent = none)
    #            $SIGNAL_DIR/xfer/index.txt   "SKX1" + lines hex(name)\tsize\tmtime
    #            $SIGNAL_DIR/xfer/done-<id>.txt   "ok" | "error: <msg>"
    #   requests (Chromium downloads into $CHROMIUM_DOWNLOAD_DIR):
    #            SKXFER-W-<id>-<hexname>.skxfer   write file (payload = content)
    #            SKXFER-D-<id>.skxfer             delete  (payload = hex name)
    #            SKXFER-M-<id>.skxfer             rename  (payload = hex old \n hex new)
    #
    # SECURITY: the watcher runs FIXED operations only — nothing from the
    # browser is ever executed. Names are hex-decoded then re-validated
    # (no "/", no leading ".", no control chars, <= 200 bytes), and every
    # operation is confined to the transfer mount root. Runs in BOTH normal
    # and Temporary sessions (the Transfer Drive is deliberately available
    # in Temporary mode — see task #91 note on the transfer mount above).
    # >>> SKX_TRANSFER_WATCHER_BEGIN
    _skx_hex_decode() {
        # hex → bytes; rejects odd length / non-hex. Prints decoded string.
        local hex="$1"
        [ -n "$hex" ] || return 1
        [ $(( ${#hex} % 2 )) -eq 0 ] || return 1
        case "$hex" in *[!0-9a-f]*) return 1 ;; esac
        printf '%b' "$(printf '%s' "$hex" | sed 's/../\\x&/g')"
    }
    _skx_name_ok() {
        local n="$1"
        [ -n "$n" ] || return 1
        case "$n" in .*|*/*) return 1 ;; esac
        [ "$(printf '%s' "$n" | LC_ALL=C tr -d '\000-\037\177' | wc -c)" -eq "$(printf '%s' "$n" | wc -c)" ] || return 1
        [ "$(printf '%s' "$n" | wc -c)" -le 200 ] || return 1
        return 0
    }
    _skx_write_index() {
        local T="$1" D="$2" f b hex sz mt
        {
            echo "SKX1"
            for f in "$T"/*; do
                [ -f "$f" ] || continue
                b=$(basename "$f")
                case "$b" in .*) continue ;; esac
                hex=$(printf '%s' "$b" | od -An -v -tx1 | tr -d ' \n')
                sz=$(stat -c '%s' "$f" 2>/dev/null || echo 0)
                mt=$(stat -c '%Y' "$f" 2>/dev/null || echo 0)
                printf '%s\t%s\t%s\n' "$hex" "$sz" "$mt"
            done
        } > "$D/index.txt.tmp" 2>/dev/null && mv -f "$D/index.txt.tmp" "$D/index.txt"
    }
    _skx_transfer_watcher() {
        # $1 = request (download) dir, $2 = state dir
        local REQ_DIR="$1" D="$2" T LAST_T="" LAST_SIG="" SIG REQ B OP ID HEX NAME NAME2 RES
        mkdir -p "$D"; chmod 755 "$D" 2>/dev/null || true
        rm -f "$D"/ready.txt "$D"/index.txt "$D"/done-*.txt 2>/dev/null
        rm -f "$REQ_DIR"/SKXFER-*.skxfer 2>/dev/null   # stale requests from a crash
        while true; do
            T=$(find_transfer_drive 2>/dev/null || true)
            if [ -n "$T" ] && [ -d "$T" ]; then
                if [ "$T" != "$LAST_T" ]; then
                    printf '%s\n' "$T" > "$D/ready.txt.tmp" && mv -f "$D/ready.txt.tmp" "$D/ready.txt"
                    LAST_T="$T"; LAST_SIG=""
                    echo "Transfer Watcher: drive available at $T"
                fi
            else
                if [ -n "$LAST_T" ]; then echo "Transfer Watcher: drive no longer available"; fi
                rm -f "$D/ready.txt" "$D/index.txt"
                LAST_T=""; LAST_SIG=""
            fi

            for REQ in "$REQ_DIR"/SKXFER-*.skxfer; do
                [ -f "$REQ" ] || continue
                B=$(basename "$REQ" .skxfer)
                OP=$(printf '%s' "$B" | cut -d- -f2)
                ID=$(printf '%s' "$B" | cut -d- -f3)
                HEX=$(printf '%s' "$B" | cut -d- -f4)
                RES="ok"
                case "$ID" in ''|*[!a-z0-9]*) rm -f "$REQ"; continue ;; esac
                if [ -z "$LAST_T" ]; then
                    RES="error: Transfer Drive is not mounted"
                else
                    case "$OP" in
                    W)
                        NAME=$(_skx_hex_decode "$HEX") || NAME=""
                        if ! _skx_name_ok "$NAME"; then
                            RES="error: invalid file name"
                        elif cp -f "$REQ" "$LAST_T/.skx-$ID.tmp" 2>/dev/null \
                             && mv -f "$LAST_T/.skx-$ID.tmp" "$LAST_T/$NAME" 2>/dev/null; then
                            sync
                            echo "Transfer Watcher: wrote $NAME ($(stat -c '%s' "$LAST_T/$NAME" 2>/dev/null) bytes)"
                        else
                            rm -f "$LAST_T/.skx-$ID.tmp" 2>/dev/null
                            RES="error: write failed (drive full or name not allowed on exFAT)"
                        fi
                        ;;
                    D)
                        NAME=$(_skx_hex_decode "$(head -n1 "$REQ" | tr -d '\r\n')") || NAME=""
                        if ! _skx_name_ok "$NAME"; then
                            RES="error: invalid file name"
                        elif [ ! -f "$LAST_T/$NAME" ]; then
                            RES="error: notfound"
                        elif rm -f "$LAST_T/$NAME" 2>/dev/null; then
                            sync
                            echo "Transfer Watcher: deleted $NAME"
                        else
                            RES="error: delete failed"
                        fi
                        ;;
                    M)
                        NAME=$(_skx_hex_decode "$(sed -n 1p "$REQ" | tr -d '\r\n')") || NAME=""
                        NAME2=$(_skx_hex_decode "$(sed -n 2p "$REQ" | tr -d '\r\n')") || NAME2=""
                        if ! _skx_name_ok "$NAME" || ! _skx_name_ok "$NAME2"; then
                            RES="error: invalid file name"
                        elif [ ! -f "$LAST_T/$NAME" ]; then
                            RES="error: notfound"
                        elif mv -f "$LAST_T/$NAME" "$LAST_T/$NAME2" 2>/dev/null; then
                            sync
                            echo "Transfer Watcher: renamed $NAME → $NAME2"
                        else
                            RES="error: rename failed (name not allowed on exFAT?)"
                        fi
                        ;;
                    *)
                        RES="error: unknown request"
                        ;;
                    esac
                fi
                rm -f "$REQ"
                # Refresh the index BEFORE acknowledging so the app's
                # follow-up listing already reflects this operation.
                [ -n "$LAST_T" ] && _skx_write_index "$LAST_T" "$D"
                LAST_SIG=""
                printf '%s\n' "$RES" > "$D/done-$ID.txt.tmp" && mv -f "$D/done-$ID.txt.tmp" "$D/done-$ID.txt"
            done

            # Keep the index current for changes made by other watchers
            # (e.g. .7z backups): regenerate only when the listing changes.
            if [ -n "$LAST_T" ]; then
                SIG=$(ls -la --time-style=+%s "$LAST_T" 2>/dev/null | cksum)
                if [ "$SIG" != "$LAST_SIG" ]; then
                    _skx_write_index "$LAST_T" "$D"
                    LAST_SIG="$SIG"
                fi
            fi
            find "$D" -maxdepth 1 -name 'done-*.txt' -mmin +5 -delete 2>/dev/null
            sleep 0.4
        done
    }
    # <<< SKX_TRANSFER_WATCHER_END
    ( _skx_transfer_watcher "$CHROMIUM_DOWNLOAD_DIR" "$SIGNAL_DIR/xfer" ) &
    TRANSFER_WATCHER_PID=$!
    echo "Transfer watcher daemon started (PID $TRANSFER_WATCHER_PID) — requests: $CHROMIUM_DOWNLOAD_DIR, state: $SIGNAL_DIR/xfer"

    # -------------------------------------------------------------------
    # DISPLAY-SLEEP WATCHER DAEMON — DPMS timer bridge (Task #14/#198)
    # -------------------------------------------------------------------
    # The Settings UI exposes a "Display Sleep" minutes field; the JS
    # bridge (shared/boot.js setDisplaySleep) drops a trigger file when
    # the user changes it. This loop watches for that file, parses the
    # seconds value out of the JSON, and runs the appropriate xset DPMS
    # sequence.
    #
    # CRITICAL — X11 environment. xset speaks to the X server via the
    # $DISPLAY socket and authenticates against $XAUTHORITY. This
    # subshell is forked by safekeep-boot before Chromium launches; it
    # inherits a partial environment from openbox-autostart, but if
    # safekeep-boot is ever restarted (e.g. session crash + Restart=)
    # those env bits can be missing. Exporting them explicitly here is
    # the difference between "xset works" and "xset silently fails to
    # reach the X server" — the latter is the bug we hit on MacBook
    # Pro hardware where the inherited env was incomplete.
    #
    # Apple hardware note: modern Linux Xorg on Apple GPUs honors DPMS
    # over standard pathways once xset is reaching the server. When the
    # env was missing the xset call exited 0 silently (couldn't open
    # display) — easy to mistake for an Apple-DPMS quirk. After the
    # explicit env exports, MacBook DPMS works normally.
    #
    # Defense in depth: if xset is unavailable or fails outright (return
    # code != 0), the watcher logs the failure AND tries a fallback
    # chain: vbetool dpms off (if installed), then a best-effort write
    # of "0" to /sys/class/backlight/*/brightness. These fallbacks fire
    # on FAILURE only — the happy path is always pure xset DPMS so the
    # screen wakes on user input cleanly.
    #
    # Trigger:  DISPLAY_SLEEP_TRIGGER.json  in $SEED_DIR
    # Body:     { "seconds": N, "timestamp": <ms> }
    # No result file — the watcher just acts and deletes the trigger.
    DISPLAY_SLEEP_TRIGGER="$SEED_DIR/DISPLAY_SLEEP_TRIGGER.json"
    DISPLAY_SLEEP_LOG="/tmp/safekeep-display-sleep.log"

    (
        # Export X11 env once at subshell start. This is the fix the
        # task is centered on — without these, xset from a background
        # subshell cannot reach :0.
        export DISPLAY="${DISPLAY:-:0}"
        export XAUTHORITY="${XAUTHORITY:-/root/.Xauthority}"

        echo "Display-sleep watcher: started (DISPLAY=$DISPLAY XAUTHORITY=$XAUTHORITY)" >> "$DISPLAY_SLEEP_LOG"

        while true; do
            if [ -f "$DISPLAY_SLEEP_TRIGGER" ]; then
                # Parse "seconds" out of the JSON. Pure shell — no jq
                # dependency. Tolerates whitespace and trailing comma.
                SECONDS_VAL=$(grep -o '"seconds"[[:space:]]*:[[:space:]]*[0-9]\+' "$DISPLAY_SLEEP_TRIGGER" \
                              | grep -o '[0-9]\+' | head -1)

                if [ -z "$SECONDS_VAL" ]; then
                    echo "Display-sleep watcher: malformed trigger (no seconds field)" >> "$DISPLAY_SLEEP_LOG"
                    rm -f "$DISPLAY_SLEEP_TRIGGER" 2>/dev/null
                else
                    echo "$(date -Is) Display-sleep watcher: applying timer = ${SECONDS_VAL}s" >> "$DISPLAY_SLEEP_LOG"

                    XSET_RC=0
                    if command -v xset >/dev/null 2>&1; then
                        if [ "$SECONDS_VAL" -eq 0 ]; then
                            # 0 = disable display sleep entirely. Mirrors the
                            # autostart's default kiosk-mode setting.
                            xset s off s noblank -dpms >> "$DISPLAY_SLEEP_LOG" 2>&1 || XSET_RC=$?
                        else
                            # Re-enable DPMS first (autostart turns it off),
                            # then arm all three timers — standby, suspend,
                            # off — to the same value. We use one number for
                            # all three so the screen blanks at exactly the
                            # configured timeout regardless of which DPMS
                            # state the driver enters first.
                            xset s off s noblank +dpms >> "$DISPLAY_SLEEP_LOG" 2>&1 || XSET_RC=$?
                            xset dpms "$SECONDS_VAL" "$SECONDS_VAL" "$SECONDS_VAL" \
                                >> "$DISPLAY_SLEEP_LOG" 2>&1 || XSET_RC=$?
                        fi
                    else
                        echo "Display-sleep watcher: xset not installed" >> "$DISPLAY_SLEEP_LOG"
                        XSET_RC=127
                    fi

                    # Fallback chain on xset failure. These do NOT replace
                    # the timeout-based sleep (they're immediate-blank
                    # operations) — they're only useful if the user ALSO
                    # has a manual force-off path. Logged so the operator
                    # can see why the primary path didn't take.
                    if [ "$XSET_RC" -ne 0 ]; then
                        echo "Display-sleep watcher: xset returned $XSET_RC — see manual debug command" >> "$DISPLAY_SLEEP_LOG"
                        if command -v vbetool >/dev/null 2>&1; then
                            echo "Display-sleep watcher: vbetool available as immediate-blank fallback" >> "$DISPLAY_SLEEP_LOG"
                        fi
                        for BL in /sys/class/backlight/*/brightness; do
                            [ -w "$BL" ] && echo "Display-sleep watcher: backlight node writable: $BL" >> "$DISPLAY_SLEEP_LOG"
                        done
                    fi

                    rm -f "$DISPLAY_SLEEP_TRIGGER" 2>/dev/null
                fi
            fi
            sleep 1
        done
    ) &
    DISPLAY_SLEEP_WATCHER_PID=$!
    echo "Display-sleep watcher daemon started (PID $DISPLAY_SLEEP_WATCHER_PID)"

    # -------------------------------------------------------------------
    # BRIGHTNESS WATCHER — THE SCREEN BRIGHTNESS SLIDERS AND KEYS
    # -------------------------------------------------------------------
    # The app's brightness controls download
    #   BRIGHTNESS_REQUEST.json  { "action": "dim", "percent": 70 }
    #                            { "action": "full" | "restore" | "up" | "down" }
    # into Chromium's download folder, and this runs the root helper
    # (/usr/local/lib/safekeep/safekeep-brightness.sh) for each, oldest
    # first. "dim" is software dimming of every screen (xrandr, so it needs
    # the X display, exported here as the Display-Sleep Watcher does);
    # "full"/"restore" turn the hardware backlight up for Draw my SeedQR's
    # light box and back; "up"/"down" are the keyboard's brightness keys.
    # Only "action" and a number up to 3 digits are read from a request;
    # nothing in it is run. Both kinds of boot.
    BRIGHTNESS_HELPER="/usr/local/lib/safekeep/safekeep-brightness.sh"
    rm -f "$CHROMIUM_DOWNLOAD_DIR"/BRIGHTNESS_REQUEST*.json "$SIGNAL_DIR/brightness-before-lightbox" 2>/dev/null
    (
        export DISPLAY="${DISPLAY:-:0}"
        export XAUTHORITY="${XAUTHORITY:-/root/.Xauthority}"
        export SAFEKEEP_BRIGHTNESS_STATE="$SIGNAL_DIR/brightness-before-lightbox"
        while true; do
            if compgen -G "$CHROMIUM_DOWNLOAD_DIR/BRIGHTNESS_REQUEST*.json" > /dev/null; then
                mapfile -t BR_FILES < <(ls -tr "$CHROMIUM_DOWNLOAD_DIR"/BRIGHTNESS_REQUEST*.json 2>/dev/null)
                for BR_FILE in "${BR_FILES[@]}"; do
                    BR_BODY=$(head -c 256 "$BR_FILE" 2>/dev/null)
                    rm -f "$BR_FILE" 2>/dev/null
                    BR_ACTION=$(printf '%s' "$BR_BODY" | grep -o '"action"[[:space:]]*:[[:space:]]*"[a-z]*"' | head -1 | grep -o '"[a-z]*"$' | tr -d '"')
                    BR_PCT=$(printf '%s' "$BR_BODY" | grep -o '"percent"[[:space:]]*:[[:space:]]*[0-9]\{1,3\}' | head -1 | grep -o '[0-9]*$')
                    [ -f "$BRIGHTNESS_HELPER" ] || continue
                    case "$BR_ACTION" in
                        dim)                  [ -n "$BR_PCT" ] && bash "$BRIGHTNESS_HELPER" dim "$BR_PCT" ;;
                        full|restore|up|down) bash "$BRIGHTNESS_HELPER" "$BR_ACTION" ;;
                    esac
                done
            fi
            sleep 0.25
        done
    ) &
    BRIGHTNESS_WATCHER_PID=$!
    echo "Brightness watcher daemon started (PID $BRIGHTNESS_WATCHER_PID)"

    # -------------------------------------------------------------------
    # RESTORE WATCHER DAEMON — RELIQUARY INSPECT & COMMIT
    # -------------------------------------------------------------------
    # Handles the two-phase restore flow triggered from the Reliquary UI:
    #
    # Phase 1 — INSPECT: Extracts a .7z archive from the USB transfer drive
    #   into /tmp/reliquary, probes the contents, and returns a manifest
    #   describing what the archive contains (codex, settings, cipher, seed).
    #   Trigger:  RESTORE_INSPECT.json
    #   Result:   RESTORE_INSPECT_RESULT.json
    #
    # Phase 2 — COMMIT: Copies the extracted contents from /tmp/reliquary
    #   into the encrypted LUKS vault directories. Supports "merge" (overlay)
    #   and "overwrite" (wipe-then-copy) modes.
    #   Trigger:  RESTORE_COMMIT.json
    #   Result:   RESTORE_COMMIT_RESULT.json
    #
    # Both phases use the same trigger-file watcher pattern as the
    # Reliquary export (RELIQUARY_TRIGGER.json) and Factory Reset
    # (WIPE_TRIGGER.txt) watchers.
    # A backup's name, from the app's request: a .7z in the Transfer Drive's
    # top folder (no "/", no leading ".", no control characters), as the
    # Python check below requires too.
    _rlq_name_ok() {
        case "$1" in ""|*/*|.*) return 1 ;; esac
        case "${1,,}" in *.7z) ;; *) return 1 ;; esac
        [ "$(printf '%s' "$1" | LC_ALL=C tr -d '\000-\037\177')" = "$1" ] || return 1
        return 0
    }
    RESTORE_INSPECT_TRIGGER="$SEED_DIR/RESTORE_INSPECT.json"
    RESTORE_INSPECT_RESULT="$SEED_DIR/RESTORE_INSPECT_RESULT.json"
    RESTORE_INSPECT_ACK="$SEED_DIR/RESTORE_INSPECT_ACK.json"
    RESTORE_COMMIT_TRIGGER="$SEED_DIR/RESTORE_COMMIT.json"
    RESTORE_COMMIT_RESULT="$SEED_DIR/RESTORE_COMMIT_RESULT.json"
    RESTORE_COMMIT_ACK="$SEED_DIR/RESTORE_COMMIT_ACK.json"
    RELIQUARY_TMP="/tmp/reliquary"
    # Check a Backup: open a .7z with its password, report what it holds
    # and whether its seed is the loaded one, restore nothing, keep nothing.
    RESTORE_CHECK_TRIGGER="$SEED_DIR/RESTORE_CHECK.json"
    RESTORE_CHECK_RESULT="$SEED_DIR/RESTORE_CHECK_RESULT.json"

    (
        while true; do
            # ── Check a Backup ──
            # The app sends the archive name, its password and a SHA-256 of
            # the loaded seed's words (NFKD, lowercase, single spaces). The
            # archive is unpacked into a private folder in RAM (/tmp is
            # tmpfs), probed, and deleted before the result is written. Only
            # yes/no and counts go back: never the backup's words.
            if [ -f "$RESTORE_CHECK_TRIGGER" ]; then
                echo "Restore Watcher: check trigger detected"
                CHECK_USB=$(find_transfer_drive)
                python3 - "$RESTORE_CHECK_TRIGGER" "$RESTORE_CHECK_RESULT" "$CHECK_USB" "$VAULT_MOUNT" <<'CHECK_PY'
import hashlib, json, os, shutil, subprocess, sys, tempfile, unicodedata
trigger, result_path, usb, vault_mount = sys.argv[1:5]
out = {"ok": False}
work = None
try:
    with open(trigger) as f:
        req = json.load(f)
    os.remove(trigger)
    out["id"] = str(req.get("id", ""))[:40]
    name = req.get("filename") or ""
    pw = req.get("password") or ""
    want = (req.get("seedHash") or "").lower()
    if not usb or not os.path.isdir(usb):
        raise RuntimeError("No USB transfer drive detected.")
    if not name or "/" in name or name.startswith(".") or not name.lower().endswith(".7z"):
        raise RuntimeError("Not a .7z backup name.")
    archive = os.path.join(usb, name)
    if not os.path.isfile(archive):
        raise RuntimeError("Archive not found: " + name)
    if not pw:
        raise RuntimeError("Password is required.")
    work = tempfile.mkdtemp(prefix="reliquary-check-", dir="/tmp")
    p = subprocess.run(["7z", "x", "-o" + work, "-p" + pw, archive, "-y"],
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=300)
    if p.returncode != 0:
        msg = p.stdout.decode("utf-8", "replace")
        raise RuntimeError("7z extraction failed (code %d): %s" % (p.returncode, " ".join(msg.split())[-300:]))
    root = None
    for c in (work + vault_mount, work, os.path.join(work, ".safekeep-vault")):
        if any(os.path.isdir(os.path.join(c, d)) for d in ("codex", "passphrases", "settings", "seeds", "documents", "twofa")):
            root = c
            break
    if root is None:
        for dp, dns, _ in os.walk(work):
            if "codex" in dns or "passphrases" in dns or "documents" in dns or "twofa" in dns:
                root = dp
                break
    if root is None:
        raise RuntimeError("This backup holds no vault data: no notes, documents, saved passphrases, 2FA codes, settings or seed.")
    isdir = lambda d: os.path.isdir(os.path.join(root, d))
    def entries(path, key):   # how many 2FA accounts or Seed Vault seeds
        try:
            with open(os.path.join(root, path), encoding="utf-8") as f:
                return len(list(json.load(f)[key]))
        except (OSError, ValueError, KeyError, TypeError):
            return 0
    out.update(ok=True, codex=isdir("codex"), settings=isdir("settings"),
               cipher=isdir("passphrases"), seed=False, seedMatch=None,
               codexCount=len([f for f in os.listdir(os.path.join(root, "codex")) if f.endswith(".html")]) if isdir("codex") else 0,
               cipherCount=len([f for f in os.listdir(os.path.join(root, "passphrases")) if not f.startswith(".")]) if isdir("passphrases") else 0,
               documents=isdir("documents"),
               documentsCount=len([f for f in os.listdir(os.path.join(root, "documents")) if f.endswith(".meta.json")]) if isdir("documents") else 0,
               twofaCount=entries("twofa/2fa-backup.json", "accounts"),
               seedVaultCount=entries("seeds/seed-vault.json", "seeds"))
    seed_file = os.path.join(root, "seeds", "master-seed.json")
    if os.path.isfile(seed_file):
        try:
            with open(seed_file) as f:
                words = json.load(f).get("mnemonic") or ""
        except Exception:
            words = ""
        if words:
            out["seed"] = True
            norm = " ".join(unicodedata.normalize("NFKD", words).lower().split())
            if want:
                out["seedMatch"] = hashlib.sha256(norm.encode("utf-8")).hexdigest() == want
except subprocess.TimeoutExpired:
    out = {"ok": False, "id": out.get("id", ""), "error": "Checking the backup took too long."}
except Exception as e:
    out = {"ok": False, "id": out.get("id", ""), "error": str(e)}
finally:
    if work:
        shutil.rmtree(work, ignore_errors=True)
    if os.path.exists(trigger):
        os.remove(trigger)
tmp = result_path + ".tmp"
with open(tmp, "w") as f:
    json.dump(out, f)
os.replace(tmp, result_path)
print("Restore Watcher: check done ok=%s seed=%s match=%s" % (out.get("ok"), out.get("seed"), out.get("seedMatch")))
CHECK_PY
                # The app reads the result within a few seconds; don't leave it
                # (but leave a newer check's result alone).
                CHECK_SNAP=$(cksum < "$RESTORE_CHECK_RESULT" 2>/dev/null)
                ( sleep 30; [ "$(cksum < "$RESTORE_CHECK_RESULT" 2>/dev/null)" = "$CHECK_SNAP" ] && rm -f "$RESTORE_CHECK_RESULT" ) &
            fi

            # ── Phase 1: INSPECT ──
            if [ -f "$RESTORE_INSPECT_TRIGGER" ]; then
                echo "Restore Watcher: inspect trigger detected — extracting archive..."
                INSPECT_ID=$(_rlq_id "$RESTORE_INSPECT_TRIGGER")
                _rlq_begin "$RESTORE_INSPECT_RESULT" "$RESTORE_INSPECT_ACK" "$INSPECT_ID"

                # Pre-flight: 7z must be installed
                if ! command -v 7z >/dev/null 2>&1; then
                    _rlq_result "$RESTORE_INSPECT_RESULT" "$INSPECT_ID" '{"ok":false,"error":"7z (p7zip-full) is not installed."}'
                    rm -f "$RESTORE_INSPECT_TRIGGER"
                    sleep 1
                    continue
                fi

                # Dynamically detect the USB transfer drive
                USB_SRC=$(find_transfer_drive)
                if [ -z "$USB_SRC" ]; then
                    _rlq_result "$RESTORE_INSPECT_RESULT" "$INSPECT_ID" '{"ok":false,"error":"No USB transfer drive detected. Insert the drive and try again."}'
                    rm -f "$RESTORE_INSPECT_TRIGGER"
                    echo "Restore Watcher: FAILED — no USB drive"
                    sleep 1
                    continue
                fi
                echo "Restore Watcher: USB drive resolved → $USB_SRC"

                # Parse trigger JSON — extract filename and password
                INSPECT_DATA=$(python3 -c "
import json, sys
try:
    with open('$RESTORE_INSPECT_TRIGGER') as f:
        data = json.load(f)
    print(data.get('filename', ''))
    print(data.get('password', ''))
except Exception as e:
    sys.exit(1)
" 2>/dev/null)

                ARCHIVE_FILE=$(echo "$INSPECT_DATA" | sed -n '1p')
                ARCHIVE_PW=$(echo "$INSPECT_DATA" | sed -n '2p')

                if [ -z "$ARCHIVE_FILE" ] || ! _rlq_name_ok "$ARCHIVE_FILE"; then
                    _rlq_result "$RESTORE_INSPECT_RESULT" "$INSPECT_ID" '{"ok":false,"error":"Not a .7z backup name."}'
                    rm -f "$RESTORE_INSPECT_TRIGGER"
                    sleep 1
                    continue
                fi

                ARCHIVE_PATH="$USB_SRC/$ARCHIVE_FILE"
                echo "Restore Watcher: archive=$ARCHIVE_PATH  pw_len=${#ARCHIVE_PW}"
                if [ ! -f "$ARCHIVE_PATH" ]; then
                    _rlq_fail "$RESTORE_INSPECT_RESULT" "$INSPECT_ID" "Archive not found: $ARCHIVE_FILE"
                    rm -f "$RESTORE_INSPECT_TRIGGER"
                    echo "Restore Watcher: FAILED — file not found: $ARCHIVE_PATH"
                    sleep 1
                    continue
                fi

                # Extract to temp directory
                rm -rf "$RELIQUARY_TMP"
                mkdir -p "$RELIQUARY_TMP"

                echo "Restore Watcher: extracting with: 7z x -o\"$RELIQUARY_TMP\" -p\"***\" \"$ARCHIVE_PATH\" -y"
                OUTPUT=$(7z x -o"$RELIQUARY_TMP" -p"$ARCHIVE_PW" "$ARCHIVE_PATH" -y 2>&1)
                EXIT_CODE=$?
                echo "Restore Watcher: 7z exit code=$EXIT_CODE"

                if [ $EXIT_CODE -ne 0 ]; then
                    SAFE_OUTPUT=$(echo "$OUTPUT" | head -5 | tr '\n' ' ' | cut -c1-200)
                    _rlq_fail "$RESTORE_INSPECT_RESULT" "$INSPECT_ID" "7z extraction failed (code $EXIT_CODE): $SAFE_OUTPUT"
                    rm -f "$RESTORE_INSPECT_TRIGGER"
                    rm -rf "$RELIQUARY_TMP"
                    echo "Restore Watcher: FAILED — 7z exit code $EXIT_CODE"
                    echo "Restore Watcher: 7z output: $OUTPUT"
                    sleep 1
                    continue
                fi

                # Diagnostic: show what was extracted
                echo "Restore Watcher: extraction complete — directory tree:"
                find "$RELIQUARY_TMP" -maxdepth 5 -type d 2>/dev/null | head -30
                echo "Restore Watcher: total files extracted: $(find "$RELIQUARY_TMP" -type f 2>/dev/null | wc -l)"

                # ── Dynamic PROBE_ROOT detection ──
                # The archive may store vault dirs at different depths depending
                # on how 7z handled the absolute source paths at backup time:
                #   Case A: /tmp/reliquary/media/.safekeep-vault/codex/...
                #   Case B: /tmp/reliquary/codex/...  (flat, prefix stripped)
                #   Case C: /tmp/reliquary/.safekeep-vault/codex/...
                #
                # We search for the first directory containing a recognized vault
                # subdirectory (codex, passphrases, settings, or seeds) and use
                # that as PROBE_ROOT.
                PROBE_ROOT=""
                for CANDIDATE in \
                    "$RELIQUARY_TMP$VAULT_MOUNT" \
                    "$RELIQUARY_TMP" \
                    "$RELIQUARY_TMP/.safekeep-vault" \
                    ; do
                    if [ -d "$CANDIDATE/codex" ] || [ -d "$CANDIDATE/passphrases" ] || \
                       [ -d "$CANDIDATE/settings" ] || [ -d "$CANDIDATE/seeds" ] || [ -d "$CANDIDATE/documents" ] || [ -d "$CANDIDATE/twofa" ]; then
                        PROBE_ROOT="$CANDIDATE"
                        break
                    fi
                done

                # Fallback: search the tree for any 'codex' or 'passphrases' dir
                if [ -z "$PROBE_ROOT" ]; then
                    echo "Restore Watcher: known candidates failed, searching tree..."
                    FOUND_DIR=$(find "$RELIQUARY_TMP" -maxdepth 5 -type d \( -name codex -o -name passphrases -o -name documents -o -name twofa \) -print -quit 2>/dev/null)
                    if [ -n "$FOUND_DIR" ]; then
                        PROBE_ROOT=$(dirname "$FOUND_DIR")
                        echo "Restore Watcher: found vault dir at $FOUND_DIR → PROBE_ROOT=$PROBE_ROOT"
                    fi
                fi

                if [ -z "$PROBE_ROOT" ]; then
                    echo "Restore Watcher: FATAL — no vault directories found anywhere in extraction"
                    _rlq_fail "$RESTORE_INSPECT_RESULT" "$INSPECT_ID" "This backup holds no vault data: no notes, documents, saved passphrases, 2FA codes, settings or seed."
                    rm -f "$RESTORE_INSPECT_TRIGGER"
                    rm -rf "$RELIQUARY_TMP"
                    sleep 1
                    continue
                fi

                echo "Restore Watcher: PROBE_ROOT resolved → $PROBE_ROOT"

                HAS_CODEX=false; HAS_SETTINGS=false; HAS_CIPHER=false; HAS_SEED=false; HAS_DOCS=false
                CODEX_COUNT=0; CIPHER_COUNT=0; DOCS_COUNT=0

                [ -d "$PROBE_ROOT/codex" ] && HAS_CODEX=true
                [ -d "$PROBE_ROOT/settings" ] && HAS_SETTINGS=true
                [ -d "$PROBE_ROOT/passphrases" ] && HAS_CIPHER=true
                [ -f "$PROBE_ROOT/seeds/master-seed.json" ] && HAS_SEED=true
                # How many 2FA accounts and Seed Vault seeds; always two numbers.
                read -r TWOFA_COUNT SVAULT_COUNT < <(python3 -I - "$PROBE_ROOT" <<'COUNT_PY'
import json, os, sys
def n(path, key):
    try:
        with open(os.path.join(sys.argv[1], path), encoding="utf-8") as f:
            return len(list(json.load(f)[key]))
    except (OSError, ValueError, KeyError, TypeError):
        return 0
print(n("twofa/2fa-backup.json", "accounts"), n("seeds/seed-vault.json", "seeds"))
COUNT_PY
                )
                if [ -d "$PROBE_ROOT/documents" ]; then
                    HAS_DOCS=true
                    DOCS_COUNT=$(ls "$PROBE_ROOT/documents/"*.meta.json 2>/dev/null | wc -l)
                fi

                if [ "$HAS_CODEX" = "true" ]; then
                    CODEX_COUNT=$(ls "$PROBE_ROOT/codex/"*.html 2>/dev/null | wc -l)
                fi
                if [ "$HAS_CIPHER" = "true" ]; then
                    CIPHER_COUNT=$(ls "$PROBE_ROOT/passphrases/" 2>/dev/null | wc -l)
                fi

                _rlq_result "$RESTORE_INSPECT_RESULT" "$INSPECT_ID" "{\"ok\":true,\"codex\":$HAS_CODEX,\"settings\":$HAS_SETTINGS,\"cipher\":$HAS_CIPHER,\"seed\":$HAS_SEED,\"codexCount\":$CODEX_COUNT,\"cipherCount\":$CIPHER_COUNT,\"documents\":$HAS_DOCS,\"documentsCount\":$DOCS_COUNT,\"twofaCount\":${TWOFA_COUNT:-0},\"seedVaultCount\":${SVAULT_COUNT:-0}}"
                rm -f "$RESTORE_INSPECT_TRIGGER"
                echo "Restore Watcher: inspect SUCCESS — codex=$HAS_CODEX settings=$HAS_SETTINGS cipher=$HAS_CIPHER seed=$HAS_SEED"

                # Persist the resolved PROBE_ROOT so commit copies from the
                # right place. (The password is not kept: a commit carries its
                # own and re-extracts if the unpacked copy is gone.)
                echo "$PROBE_ROOT" > "$RELIQUARY_TMP/.probe_root"
                ARCHIVE_PW=""

                # Wait for ACK, then clean up result file
                ACK_SEEN=false
                if _rlq_wait_ack "$RESTORE_INSPECT_RESULT" "$RESTORE_INSPECT_ACK" "$INSPECT_ID" \
                    "$RESTORE_INSPECT_TRIGGER" "$RESTORE_CHECK_TRIGGER" "$RESTORE_COMMIT_TRIGGER"; then
                    echo "Restore Watcher: inspect cleanup complete (ACK received)"
                    ACK_SEEN=true
                fi
                # No Restore click within the wait: don't keep the unpacked
                # backup (seed included) and its password in RAM until reboot.
                # A later Restore re-extracts from the archive (below).
                if [ "$ACK_SEEN" != true ]; then
                    rm -rf "$RELIQUARY_TMP"
                    echo "Restore Watcher: no Restore within 120 s — unpacked backup deleted"
                else
                    # Shown but not restored: delete it after 10 minutes too,
                    # unless a newer inspect or a commit has replaced it.
                    INSPECT_TOKEN="$(date +%s%N)"
                    echo "$INSPECT_TOKEN" > "$RELIQUARY_TMP/.inspect_token"
                    ( sleep 600; [ "$(cat "$RELIQUARY_TMP/.inspect_token" 2>/dev/null)" = "$INSPECT_TOKEN" ] \
                        && rm -rf "$RELIQUARY_TMP" && echo "Restore Watcher: not restored within 10 min — unpacked backup deleted" ) &
                fi
                echo "Restore Watcher: inspect phase done"
                echo "Restore Watcher: PROBE_ROOT still exists = $([ -d "$PROBE_ROOT" ] && echo YES || echo NO)"
            fi

            # ── Phase 2: COMMIT ──
            if [ -f "$RESTORE_COMMIT_TRIGGER" ]; then
                echo "Restore Watcher: commit trigger detected — writing to vault..."
                COMMIT_ID=$(_rlq_id "$RESTORE_COMMIT_TRIGGER")
                _rlq_begin "$RESTORE_COMMIT_RESULT" "$RESTORE_COMMIT_ACK" "$COMMIT_ID"
                # In use now: the 10-minute clean-up of an unpacked backup that
                # wasn't restored must not delete it halfway through the copy.
                rm -f "$RELIQUARY_TMP/.inspect_token"

                # ── Self-healing re-extraction ──
                # The commit phase must NOT depend on the inspect phase's leftover
                # /tmp/reliquary surviving. That directory is wiped by a successful
                # commit, by a fresh inspect, or by a reboot — so a second commit
                # click (or any retry) used to fail with "no extracted archive".
                # To make commit fully self-contained, re-extract the archive here
                # whenever the extraction is missing/empty, using the filename +
                # password carried in the commit trigger (same creds the inspect
                # trigger already carries — no new exposure).
                if [ ! -d "$RELIQUARY_TMP" ] || [ -z "$(ls -A "$RELIQUARY_TMP" 2>/dev/null)" ]; then
                    echo "Restore Watcher: extraction missing/empty — re-extracting from archive"
                    CM_DATA=$(python3 -c "
import json, sys
try:
    with open('$RESTORE_COMMIT_TRIGGER') as f:
        d = json.load(f)
    print(d.get('filename', ''))
    print(d.get('password', ''))
except Exception:
    print(''); print('')
" 2>/dev/null)
                    CM_FILE=$(echo "$CM_DATA" | sed -n '1p')
                    CM_PW=$(echo "$CM_DATA" | sed -n '2p')
                    if [ -n "$CM_FILE" ] && _rlq_name_ok "$CM_FILE" && command -v 7z >/dev/null 2>&1; then
                        CM_USB=$(find_transfer_drive)
                        CM_PATH="$CM_USB/$CM_FILE"
                        if [ -n "$CM_USB" ] && [ -f "$CM_PATH" ]; then
                            rm -rf "$RELIQUARY_TMP"
                            mkdir -p "$RELIQUARY_TMP"
                            CM_OUT=$(7z x -o"$RELIQUARY_TMP" -p"$CM_PW" "$CM_PATH" -y 2>&1)
                            CM_CODE=$?
                            # Ours, never the backup's: it names the folder to copy from.
                            rm -rf "$RELIQUARY_TMP/.probe_root"
                            echo "Restore Watcher: re-extract 7z exit=$CM_CODE (archive=$CM_FILE)"
                            # A damaged backup or a failing flash drive can still
                            # unpack in part. Never replace a vault with that.
                            if [ $CM_CODE -ne 0 ]; then
                                echo "Restore Watcher: re-extract output: $(echo "$CM_OUT" | head -3 | tr '\n' ' ')"
                                rm -rf "$RELIQUARY_TMP"
                                _rlq_fail "$RESTORE_COMMIT_RESULT" "$COMMIT_ID" "The backup could not be read in full this time, so nothing was restored and your vault is unchanged. Check the USB flash drive, unlock the backup again, then restore."
                                rm -f "$RESTORE_COMMIT_TRIGGER"
                                sleep 1
                                continue
                            fi
                        else
                            echo "Restore Watcher: re-extract unavailable (USB='$CM_USB' path='$CM_PATH')"
                        fi
                    else
                        echo "Restore Watcher: cannot re-extract — commit trigger has no filename or 7z missing"
                    fi
                fi

                # ── Resolve PROBE_ROOT ──
                # The inspect phase saved the dynamically-resolved path to
                # .probe_root. Read it back so we copy from wherever the
                # files actually landed (not a hardcoded assumption).
                PROBE_ROOT=""
                if [ -f "$RELIQUARY_TMP/.probe_root" ]; then
                    PROBE_ROOT=$(cat "$RELIQUARY_TMP/.probe_root")
                    echo "Restore Watcher: loaded PROBE_ROOT from .probe_root → $PROBE_ROOT"
                fi

                # Verify it actually exists
                if [ -z "$PROBE_ROOT" ] || [ ! -d "$PROBE_ROOT" ]; then
                    echo "Restore Watcher: saved PROBE_ROOT missing or invalid, re-detecting..."

                    # Re-run the same dynamic detection as inspect
                    PROBE_ROOT=""
                    for CANDIDATE in \
                        "$RELIQUARY_TMP$VAULT_MOUNT" \
                        "$RELIQUARY_TMP" \
                        "$RELIQUARY_TMP/.safekeep-vault" \
                        ; do
                        if [ -d "$CANDIDATE/codex" ] || [ -d "$CANDIDATE/passphrases" ] || \
                           [ -d "$CANDIDATE/settings" ] || [ -d "$CANDIDATE/seeds" ]; then
                            PROBE_ROOT="$CANDIDATE"
                            break
                        fi
                    done

                    if [ -z "$PROBE_ROOT" ]; then
                        FOUND_DIR=$(find "$RELIQUARY_TMP" -maxdepth 5 -type d \( -name codex -o -name passphrases -o -name documents -o -name twofa \) -print -quit 2>/dev/null)
                        if [ -n "$FOUND_DIR" ]; then
                            PROBE_ROOT=$(dirname "$FOUND_DIR")
                        fi
                    fi
                fi

                echo "Restore Watcher: final PROBE_ROOT=$PROBE_ROOT"
                echo "Restore Watcher: PROBE_ROOT exists = $([ -d "$PROBE_ROOT" ] && echo YES || echo NO)"

                if [ -z "$PROBE_ROOT" ] || [ ! -d "$PROBE_ROOT" ]; then
                    echo "Restore Watcher: FATAL — cannot locate vault data in extraction"
                    echo "Restore Watcher: ls $RELIQUARY_TMP = $(ls -la "$RELIQUARY_TMP" 2>&1 | head -10)"
                    _rlq_result "$RESTORE_COMMIT_RESULT" "$COMMIT_ID" '{"ok":false,"error":"Could not read the backup archive (extraction failed). Re-select the archive, re-enter the password, and Unlock again."}'
                    rm -f "$RESTORE_COMMIT_TRIGGER"
                    sleep 1
                    continue
                fi

                # Parse trigger for mode (merge vs overwrite)
                COMMIT_MODE=$(python3 -c "
import json, sys
try:
    with open('$RESTORE_COMMIT_TRIGGER') as f:
        data = json.load(f)
    print(data.get('mode', 'merge'))
except Exception as e:
    print('merge')
" 2>/dev/null)

                echo "Restore Watcher: mode=$COMMIT_MODE  src=$PROBE_ROOT  dest=$VAULT_MOUNT"

                # ── Build and execute the copy command locally ──
                # We do NOT use the pre-built command from boot.js because
                # it assumes a hardcoded extraction path that may not match
                # reality. Instead we build the command here using the
                # dynamically-resolved PROBE_ROOT.
                #
                # CRITICAL: We copy per-subdirectory using explicit src/. → dest/
                # syntax to guarantee dotfiles (e.g. .codex-index.json,
                # .passphrase-index.json) are included. A top-level
                # cp -a PROBE_ROOT/. VAULT/ can silently skip hidden files
                # in subdirectories on some systems.

                # Log what the archive actually contains (including dotfiles)
                echo "Restore Watcher: archive contents at PROBE_ROOT (including dotfiles):"
                for VDIR in codex passphrases twofa settings seeds documents; do
                    if [ -d "$PROBE_ROOT/$VDIR" ]; then
                        echo "  $VDIR/: $(ls -la "$PROBE_ROOT/$VDIR/" 2>/dev/null | grep -c '^-') files"
                        ls -la "$PROBE_ROOT/$VDIR/" 2>/dev/null | head -10
                    fi
                done

                COMMIT_EXIT=0
                if [ "$COMMIT_MODE" = "overwrite" ]; then
                    # Will it fit? Asked before anything is deleted: what is
                    # free now plus what the wipe frees, in KB.
                    NEED_KB=$(du -sk "$PROBE_ROOT" 2>/dev/null | cut -f1)
                    FREE_KB=$(df -Pk "$VAULT_MOUNT" 2>/dev/null | awk 'NR==2 {print $4}')
                    for VDIR in codex passphrases twofa settings documents; do
                        [ -d "$VAULT_MOUNT/$VDIR" ] && FREE_KB=$((${FREE_KB:-0} + $(du -sk "$VAULT_MOUNT/$VDIR" 2>/dev/null | cut -f1)))
                    done
                    if [ "$((${NEED_KB:-0} + 1024))" -gt "${FREE_KB:-0}" ]; then
                        echo "Restore Watcher: FAILED — backup needs $NEED_KB KB, vault has $FREE_KB KB"
                        rm -rf "$RELIQUARY_TMP"
                        _rlq_fail "$RESTORE_COMMIT_RESULT" "$COMMIT_ID" "This backup is too large for this vault, so nothing was restored and your vault is unchanged."
                        rm -f "$RESTORE_COMMIT_TRIGGER"
                        sleep 1
                        continue
                    fi
                    echo "Restore Watcher: OVERWRITE — wiping vault dirs then copying..."
                    sudo rm -rf "$VAULT_MOUNT/codex" "$VAULT_MOUNT/settings" "$VAULT_MOUNT/passphrases" "$VAULT_MOUNT/twofa" "$VAULT_MOUNT/documents"
                    # seeds/ is emptied, not deleted: it's also the app's
                    # request folder, where the result goes. The two files
                    # this session wrote at boot stay: without the vault
                    # marker the app refuses every save until a restart.
                    mkdir -p "$VAULT_MOUNT/seeds" && chmod 700 "$VAULT_MOUNT/seeds"
                    find "$VAULT_MOUNT/seeds" -mindepth 1 -maxdepth 1 \
                        ! -name .vault-sentinel.json ! -name .transfer-mount-path -exec rm -rf {} +
                fi

                # Copy back DATA only. A backup is just files; it must never
                # be able to drop a request (seeds/ is also where the app's
                # requests land: a WIPE_TRIGGER.txt there starts a factory
                # reset), a link, or a device into the vault. So: plain files
                # only, no links or special files, never writing through a
                # link already in the vault; from seeds/ only the
                # master seed and the Seed Vault;
                # elsewhere nothing named like a request; nothing from the
                # archive's top level (our backups never put files there).
                python3 -I - "$PROBE_ROOT" "$VAULT_MOUNT" <<'RESTORE_COPY_PY' || COMMIT_EXIT=$?
import os, re, shutil, stat, sys
src_root, vault = sys.argv[1], sys.argv[2]
DIRS = ['codex', 'passphrases', 'twofa', 'settings', 'seeds', 'documents']
SEEDS_KEEP = {'master-seed.json', 'seed-vault.json'}
REQUEST = re.compile(r'^(WIPE_|RELIQUARY_|RESTORE_|POWER_ACTION|DISPLAY_SLEEP|BRIGHTNESS_|PRINT_|FLASH_|'
                     r'COLDCARD_|TREZOR_|UPDATE_|SKXFER-|SKDOC-|SKREMOVE-|SAVED_WALLETS|SEED_VAULT|SEED_STORAGE)'
                     r'|\.crdownload$|^Unconfirmed ')
copied, skipped, failed = 0, [], 0

def skip(rel, why):
    skipped.append('%s (%s)' % (rel, why))

def safe_dir(path):
    """Make path a real directory inside the vault, replacing a link."""
    if os.path.islink(path):
        os.unlink(path)
    os.makedirs(path, mode=0o700, exist_ok=True)

for d in DIRS:
    src = os.path.join(src_root, d)
    if not os.path.isdir(src):
        continue
    if os.path.islink(src):
        skip(d + '/', 'a link')
        continue
    for here, dirs, files in os.walk(src, followlinks=False):
        rel_dir = os.path.relpath(here, src_root)
        for sub in list(dirs):
            if os.path.islink(os.path.join(here, sub)):
                skip(os.path.join(rel_dir, sub) + '/', 'a link')
                dirs.remove(sub)
        if d == 'seeds' and here != src:
            dirs[:] = []
            continue
        for name in files:
            rel = os.path.join(rel_dir, name)
            path = os.path.join(here, name)
            st = os.lstat(path)
            if not stat.S_ISREG(st.st_mode):
                skip(rel, 'not a plain file')
                continue
            if d == 'seeds' and name not in SEEDS_KEEP:
                skip(rel, 'not seed data')
                continue
            if REQUEST.search(name):
                skip(rel, 'named like a request')
                continue
            dest_dir = os.path.join(vault, rel_dir)
            try:
                # Every folder on the way must be a real folder in the vault.
                parts = os.path.relpath(dest_dir, vault).split(os.sep)
                cur = vault
                for part in parts:
                    cur = os.path.join(cur, part)
                    safe_dir(cur)
                dest = os.path.join(dest_dir, name)
                if os.path.islink(dest) or (os.path.exists(dest) and not os.path.isfile(dest)):
                    if os.path.isdir(dest) and not os.path.islink(dest):
                        skip(rel, 'a folder is in the way')
                        continue
                    os.unlink(dest)
                tmp = dest + '.restoring'
                shutil.copyfile(path, tmp, follow_symlinks=False)
                os.chmod(tmp, 0o600)
                os.replace(tmp, dest)
                copied += 1
            except OSError as e:
                failed += 1
                print('Restore Watcher: could not copy %s: %s' % (rel, e))
print('Restore Watcher: copied %d file(s), skipped %d' % (copied, len(skipped)))
for item in skipped[:50]:
    print('Restore Watcher:   skipped ' + item)
sys.exit(1 if failed else 0)
RESTORE_COPY_PY
                echo "Restore Watcher: copy finished (exit=$COMMIT_EXIT)"

                # Clean up temp extraction
                rm -rf "$RELIQUARY_TMP"

                # Documents: rebuild the index from what was restored (the
                # restored index may be from another vault, with its free
                # space and errors).
                mkdir -p "$VAULT_MOUNT/documents" && chmod 700 "$VAULT_MOUNT/documents"
                python3 -I /usr/local/lib/safekeep/safekeep-documents.py index "$VAULT_MOUNT/documents" 2>&1 || true

                # The lists of notes and passphrases too: an older backup's may
                # be damaged, and the app reads them right after this.
                _skb_write_indexes || true
                _skb_vault_files || true

                # Post-copy verification: explicitly check dotfiles survived
                echo "Restore Watcher: post-copy dotfile verification:"
                for VDIR in codex passphrases twofa settings seeds documents; do
                    if [ -d "$VAULT_MOUNT/$VDIR" ]; then
                        DOTCOUNT=$(ls -la "$VAULT_MOUNT/$VDIR/" 2>/dev/null | grep '^\-.*\.' | grep -c '^\-')
                        echo "  $VDIR/: $(ls -la "$VAULT_MOUNT/$VDIR/" 2>/dev/null)"
                    fi
                done

                if [ $COMMIT_EXIT -eq 0 ]; then
                    _rlq_result "$RESTORE_COMMIT_RESULT" "$COMMIT_ID" '{"ok":true}'
                    echo "Restore Watcher: commit SUCCESS — vault restored"
                    echo "Restore Watcher: vault contents after restore:"
                    ls -la "$VAULT_MOUNT/" 2>/dev/null | head -15
                else
                    _rlq_fail "$RESTORE_COMMIT_RESULT" "$COMMIT_ID" "Copy to vault failed (code $COMMIT_EXIT)."
                    echo "Restore Watcher: FAILED — cp exit code $COMMIT_EXIT"
                fi

                rm -f "$RESTORE_COMMIT_TRIGGER"

                _rlq_wait_ack "$RESTORE_COMMIT_RESULT" "$RESTORE_COMMIT_ACK" "$COMMIT_ID" \
                    "$RESTORE_COMMIT_TRIGGER" "$RESTORE_INSPECT_TRIGGER" "$RESTORE_CHECK_TRIGGER" \
                    && echo "Restore Watcher: commit cleanup complete (ACK received)"
            fi

            sleep 1
        done
    ) &
    RESTORE_WATCHER_PID=$!
    echo "Restore watcher daemon started (PID $RESTORE_WATCHER_PID)"

    # -------------------------------------------------------------------
    # KIOSK MODE — TRUE BORDERLESS FULLSCREEN
    # -------------------------------------------------------------------
    # --kiosk: launches Chromium in fullscreen kiosk mode (no address bar,
    #          no window decorations, no task switching UI). Combined with
    #          --app, this removes ALL browser chrome.
    # --start-fullscreen: belt-and-suspenders fullscreen enforcement.
    # --window-position / --window-size: ensures Chromium grabs the entire
    #          display even if kiosk mode doesn't auto-detect resolution.
    # --noerrdialogs / --disable-infobars / --disable-session-crashed-bubble:
    #          suppress any pop-over dialogs that could break the kiosk UX.
    # --load-extension=…/quiet-downloads: hides the "Download started. To
    #          see it, press Esc." message Chromium shows in kiosk mode for
    #          every request file the app writes to the download folder
    #          (quiet-downloads/background.js). The files are still written.
    #
    # The tint2 panel is killed BEFORE Chromium launches so the OS taskbar,
    # system tray, and clock are completely obliterated from the screen.
    # -------------------------------------------------------------------
    pkill -f tint2 2>/dev/null || true

    # Launch Chromium in BLOCKING mode (no &). When the kiosk window closes
    # (via skui_shutdownVault() calling window.close()), this line unblocks
    # and the script proceeds to poweroff, cutting power to RAM.
    #
    # FLAG NOTES (Phase 1 lockdown — 2026-04-17):
    #   --disable-dev-tools     CRITICAL. Hard-closes DevTools even if the
    #                           managed policy layer is somehow bypassed.
    #                           Without this, F12 exposes the full JS heap
    #                           (every mnemonic in every loaded tool) to
    #                           anyone with physical keyboard access.
    #   --test-type             REMOVED. Google documents this as "not for
    #                           production" — relaxed policy enforcement.
    #                           Kiosk works without it.
    #   --disable-web-security  REMOVED (2026-11). Chromium ignored it on
    #                           every boot ("Web security may only be disabled
    #                           if '--user-data-dir' is also specified with a
    #                           non-default value"), and the app's file://
    #                           reads work through --allow-file-access-from-
    #                           files. Now that each session has its own
    #                           --user-data-dir, keeping the flag would turn
    #                           web security off for real: it stays out.
    #   --user-data-dir         A new, empty profile in RAM for every session
    #                           (the previous one is deleted). A new Chromium
    #                           can then never hand its window to a leftover
    #                           browser of the previous session, which showed
    #                           a Temporary Session that nothing in this script
    #                           was waiting on.
    #   --no-sandbox            RETAINED. Chromium refuses to start its
    #                           sandbox when invoked as root (which the
    #                           live-boot systemd launcher is). Moving to
    #                           a non-root user + SUID-root chrome-sandbox
    #                           is a Phase 2 task.
    #   --allow-file-access-    Needed because boot.html is loaded via
    #     from-files            file:// and reads sibling files.
    # Time-stamped exit-code capture so we can distinguish a genuine
    # user-requested shutdown (Chromium ran for a while, user closed it
    # via the dashboard Power Options modal) from a launch failure
    # (binary missing, library missing, segfault during init, etc.).
    # Without this, EVERY Chromium exit cascaded into sudo poweroff
    # below, which on a launch failure would casper-shutdown the box
    # before any error message was readable.
    # Chromium processes still running (not zombies). The browser and its
    # helpers are named "chrome" (/opt/ungoogled-chromium/chrome); the crash
    # reporter (chrome_crashpad) can outlive the browser, so it is not counted.
    _skb_old_chromium() {
        ps -eo stat=,comm= 2>/dev/null | awk '$1 !~ /^Z/ && $2 == "chrome" { f = 1 } END { exit !f }'
    }
    _skb_log_chromium() {
        echo "[BOOT] Chromium processes ($1):"
        ps -eo pid=,ppid=,stat=,etimes=,comm=,args= 2>/dev/null \
            | awk '$5 == "chrome" { print "         " substr($0, 1, 220) }' | head -n 12
        # Save the log to the data partition now: if this session then has to
        # be ended with the power button, the evidence is not lost with /tmp.
        if mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
            cp -a /tmp/safekeep-boot.log "$DATA_MOUNT/safekeep-boot.log" 2>/dev/null || true
            sync
        fi
    }

    # Wait for the browser of a previous session to finish exiting (after a
    # Lock it can take a few seconds), and stop it if it hangs on.
    if _skb_old_chromium; then
        _skb_log_chromium "before launch"
        echo "[BOOT] A previous Chromium is still running — waiting for it to exit..."
        for _skb_w in $(seq 1 40); do
            _skb_old_chromium || break
            sleep 0.25
        done
        if _skb_old_chromium; then
            echo "[BOOT] Previous Chromium still running after 10 s — stopping it."
            pkill -TERM -x chrome 2>/dev/null || true
            sleep 1
            pkill -KILL -x chrome 2>/dev/null || true
            sleep 0.5
        fi
        echo "[BOOT] Previous Chromium gone."
    fi

    # Fresh profile for this session (see --user-data-dir above). Only
    # deleted once no Chromium is left running.
    SKB_PROFILE_ROOT="/tmp/safekeep-chromium"
    _skb_old_chromium || rm -rf "$SKB_PROFILE_ROOT" 2>/dev/null || true
    CHROMIUM_PROFILE_DIR="$SKB_PROFILE_ROOT/session-$(date +%s)-$$"
    mkdir -p "$CHROMIUM_PROFILE_DIR" && chmod 700 "$SKB_PROFILE_ROOT" "$CHROMIUM_PROFILE_DIR"
    echo "[BOOT] Chromium profile: $CHROMIUM_PROFILE_DIR"

    CHROMIUM_START_EPOCH=$(date +%s)
    sk_mark "Chromium starting"
    sk_timing_report &
    # Binary is `ungoogled-chromium` from the xtradeb/apps PPA. The
    # package name is unique to that PPA — Canonical's official repos
    # don't ship a competing package — so there is no apt-pin needed
    # and no risk of accidentally getting the snap-transitional
    # `chromium-browser` wrapper that bit earlier builds. The binary
    # lives at /usr/bin/ungoogled-chromium and is a real native
    # Chromium build with Google services / telemetry stripped, which
    # is a slightly stronger fit for the SafeKeep kiosk's air-gapped
    # threat model than vanilla Chromium would be.
    ungoogled-chromium \
        --kiosk \
        --start-fullscreen \
        --app="$LAUNCH_URL" \
        --disable-dev-tools \
        --incognito \
        --force-device-scale-factor="$SCALE_FACTOR" \
        --no-first-run \
        --allow-file-access-from-files \
        --user-data-dir="$CHROMIUM_PROFILE_DIR" \
        --disable-gpu \
        --password-store=basic \
        --disable-notifications \
        --noerrdialogs \
        --disable-infobars \
        --disable-session-crashed-bubble \
        --use-fake-ui-for-media-stream \
        --disable-features=XdgDesktopPortalFilePicker,NativeNotifications \
        --load-extension=/usr/local/lib/safekeep/quiet-downloads \
        --no-sandbox
    CHROMIUM_EXIT=$?
    CHROMIUM_ELAPSED=$(( $(date +%s) - CHROMIUM_START_EPOCH ))
    echo "[BOOT] Chromium exited after ${CHROMIUM_ELAPSED}s with status ${CHROMIUM_EXIT}"

    # The process we started can return within seconds while a Chromium it
    # handed off to (or relaunched) keeps showing the session: seen when a
    # Temporary Session was started right after a Lock. That is not a launch
    # failure. Wait for the browser that is really running to close, then
    # carry on as for any session (power sequence → Lock → unlock prompt).
    # Without this the fast-fail check below halted the script for good, and
    # closing that session left a blank screen.
    if [ "$CHROMIUM_ELAPSED" -lt 5 ] && _skb_old_chromium; then
        _skb_log_chromium "after a ${CHROMIUM_ELAPSED}s return"
        echo "[BOOT] Chromium is still running: waiting for the session to close."
        while _skb_old_chromium; do
            sleep 0.5
        done
        CHROMIUM_ELAPSED=$(( $(date +%s) - CHROMIUM_START_EPOCH ))
        echo "[BOOT] Chromium closed after ${CHROMIUM_ELAPSED}s"
    fi

    # ====================================================================
    # FAST-FAIL DIAGNOSTIC HALT
    # ====================================================================
    # If Chromium died within 5 seconds of launch, it almost certainly
    # failed to start (missing binary, missing library, sandbox refused,
    # display unreachable, etc.) — the user did not request a shutdown.
    # Issuing sudo poweroff in this state hides the underlying error and
    # produces the "Please remove the installation medium" + I/O-error
    # casper-shutdown screen that's been confusing first-boot QA.
    #
    # Instead: persist a copy of the boot log to /mnt/safekeep-data
    # (which survives the poweroff because it's the persistent ext4
    # partition, not casper tmpfs), print a clear diagnostic to /dev/tty1,
    # and sleep forever. The user can take a photo of tty1, then pull the
    # USB and read the log on another machine. This is the ONLY way to
    # diagnose Chromium-launch failures on a hardened kiosk where every
    # getty is masked and dropping to a shell is impossible.
    if [ "$CHROMIUM_ELAPSED" -lt 5 ]; then
        # Persist the in-memory boot log to the data partition. /tmp is
        # tmpfs and gets wiped on poweroff; /mnt/safekeep-data is ext4
        # and survives. After this halt the user pulls the USB, mounts
        # safekeep-data on a Mac/Linux box, and reads the log there.
        if mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
            cp -a /tmp/safekeep-boot.log "$DATA_MOUNT/safekeep-boot.log" 2>/dev/null || true
            sync
        fi

        if [ -w /dev/tty1 ]; then
            {
                printf '\033[2J\033[H\r'
                printf '\r\n'
                printf '    ================================================================\r\n'
                printf '    SAFEKEEP DIAGNOSTIC HALT\r\n'
                printf '    ================================================================\r\n'
                printf '\r\n'
                printf '    Chromium exited %ss after launch with status %s.\r\n' \
                    "${CHROMIUM_ELAPSED}" "${CHROMIUM_EXIT}"
                printf '    This is too fast to be a deliberate shutdown — it is a launch\r\n'
                printf '    failure. Auto-poweroff has been suppressed so this message\r\n'
                printf '    stays on screen for diagnosis.\r\n'
                printf '\r\n'
                printf '    To diagnose:\r\n'
                printf '      1. Take a photo of this screen.\r\n'
                printf '      2. Hold the power button to force shutdown.\r\n'
                printf '      3. Insert the USB into another computer.\r\n'
                printf '      4. Mount the partition labeled "safekeep-data".\r\n'
                printf '      5. Read the file: safekeep-boot.log\r\n'
                printf '\r\n'
                printf '    Send the photo + log file to the SafeKeep team to diagnose.\r\n'
                printf '    ================================================================\r\n'
                printf '\r\n'
            } > /dev/tty1 2>/dev/null || true
        fi

        # Block forever so the diagnostic stays visible. The user must
        # hold-power-button or pull the USB to recover. Better than a
        # silent reboot loop.
        exec sleep infinity
    fi

    # ---- POWER SEQUENCE ----
    # Chromium ran for ${CHROMIUM_ELAPSED}s — long enough to be a real
    # user session, not a launch crash. Proceed to the normal power
    # sequence: kill the wipe watcher daemon, then read the POWER_ACTION
    # signal file (dropped by the dashboard Power Options modal) to
    # decide between reboot and poweroff.
    kill "$WIPE_WATCHER_PID" 2>/dev/null || true

    # Persist the boot log to the data partition before the poweroff
    # erases /tmp. Keeps a forensic trail even on clean shutdowns so the
    # next boot's "noticeably longer load" or any other anomaly can be
    # diagnosed from outside the box.
    if mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
        cp -a /tmp/safekeep-boot.log "$DATA_MOUNT/safekeep-boot.log" 2>/dev/null || true
        sync
    fi

    # ── Default action: LOCK (NOT poweroff) ──
    # A lost / garbled / never-written signal must NEVER auto-power-off the box.
    # The power-action file arrives via Chromium's asynchronous download
    # pipeline (the only file-write path a sandbox-less-but-still-browser
    # renderer has — fetch/XHR to file:// are read-only and there is no Node fs
    # bridge). If Chromium exits before that download flushes, the file is
    # absent — and defaulting to poweroff turned every such miss into a
    # shutdown. That is exactly the Lock-powers-off bug. We now default to
    # 'lock': on a missing/unknown signal we evict the LUKS keys and return to
    # the native unlock prompt (safe — Chromium's heap is already freed on exit,
    # and lock is strictly less destructive than poweroff). An EXPLICIT
    # 'poweroff'/'reboot' that actually lands still powers off / reboots.
    POWER_ACTION="lock"
    PA_FILE_EXISTED="no"
    REQUESTED=""
    if [ -f "$POWER_ACTION_READ_PATH" ]; then
        PA_FILE_EXISTED="yes"
        # Read the first line and trim whitespace/newlines.
        REQUESTED=$(head -n 1 "$POWER_ACTION_READ_PATH" 2>/dev/null | tr -d '[:space:]')
        case "$REQUESTED" in
            reboot|poweroff|lock|passphrase|securitykey)
                POWER_ACTION="$REQUESTED"
                ;;
            *)
                echo "Power-action file contained unrecognized value '$REQUESTED' — defaulting to lock (never auto-poweroff)."
                ;;
        esac
        # Shred and remove the signal file so nothing persists. On tmpfs
        # (ephemeral) this is moot; on the encrypted seeds dir it is still
        # cheap insurance against stale signals on next boot.
        shred -u "$POWER_ACTION_READ_PATH" 2>/dev/null || rm -f "$POWER_ACTION_READ_PATH" 2>/dev/null || true
    else
        echo "No POWER_ACTION.txt found — defaulting to lock (never auto-poweroff on a lost signal)."
    fi
    echo "Power sequence: $POWER_ACTION"

    # ── Power-action telemetry (multi-sink, survives poweroff) ──
    # Build the diagnostic string once, then write it everywhere that can
    # outlive a poweroff. /tmp is RAM-backed and lost on power-off, so it is
    # useless for diagnosing a lock that powers the box off.
    _PA_DIAG="=== power-action eval $(date -u +%Y-%m-%dT%H:%M:%SZ) ===
read_path   : $POWER_ACTION_READ_PATH
file_existed: $PA_FILE_EXISTED
requested   : '${REQUESTED:-<none>}'
resolved    : '$POWER_ACTION'
chromium_elapsed_s: ${CHROMIUM_ELAPSED:-?}"
    echo "$_PA_DIAG"

    # Sink 1 — the ENCRYPTED VAULT. It is guaranteed mounted at this point (the
    # user is in an unlocked session; the lock branch below has not unmounted yet
    # and the poweroff fallthrough never unmounts). ext4-on-LUKS = persistent.
    # Read after the fact, once you have unlocked again:
    #     /media/.safekeep-vault/power-debug.log
    if mountpoint -q "$VAULT_MOUNT" 2>/dev/null; then
        printf '%s\n\n' "$_PA_DIAG" >> "$VAULT_MOUNT/power-debug.log" 2>/dev/null || true
        cp -a /tmp/safekeep-boot.log "$VAULT_MOUNT/safekeep-boot.log" 2>/dev/null || true
        sync
    fi

    # Sink 2 — the plaintext DATA partition (label "safekeep-data"). Lets you read
    # the log by pulling the USB WITHOUT unlocking. It may have been unmounted by
    # the unlock flow, so mount it best-effort first. NOTE the real path is
    # /mnt/safekeep-data (NOT /media/safekeep-data). When you pull the USB and
    # mount the "safekeep-data" partition on another computer, the file is at the
    # PARTITION ROOT: <mountpoint>/safekeep-power-debug.log
    if ! mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
        _PA_DBG_PART=$(blkid -L "$DATA_LABEL" 2>/dev/null || true)
        if [ -n "$_PA_DBG_PART" ]; then
            sudo mkdir -p "$DATA_MOUNT" 2>/dev/null || true
            sudo mount "$_PA_DBG_PART" "$DATA_MOUNT" 2>/dev/null || true
        fi
    fi
    if mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
        printf '%s\n\n' "$_PA_DIAG" >> "$DATA_MOUNT/safekeep-power-debug.log" 2>/dev/null || true
        cp -a /tmp/safekeep-boot.log "$DATA_MOUNT/safekeep-boot.log" 2>/dev/null || true
        sync
    fi

    # Sink 3 — ON SCREEN, only when the signal is MISSING. file_existed=no means
    # Chromium exited without leaving a POWER_ACTION.txt, so the daemon is about
    # to take its default (poweroff) — i.e. the lock signal never arrived. X is
    # still up here, so surface it in a blocking zenity dialog the user can read
    # and photograph BEFORE the box powers off. A normal poweroff/reboot/lock
    # (file_existed=yes) skips this entirely.
    if [ "$PA_FILE_EXISTED" = "no" ]; then
        echo "Power-action: SIGNAL MISSING — no POWER_ACTION.txt at $POWER_ACTION_READ_PATH; defaulting to '$POWER_ACTION' (lock, never poweroff)."
        export DISPLAY="${DISPLAY:-:0}"
        export XAUTHORITY="${XAUTHORITY:-/root/.Xauthority}"
        # Best-effort, auto-dismissing (--timeout) so it can NEVER hang the lock.
        zenity --info --title="SafeKeep — Locking (signal not received)" --width=560 --timeout=15 \
            --text="The browser closed without leaving a power-action signal, so SafeKeep is LOCKING by default — it will NOT power off. Re-enter your vault passphrase at the prompt.\n\n$_PA_DIAG\n\nSaved to /media/.safekeep-vault/power-debug.log (and the safekeep-data partition if available)." 2>/dev/null || true
    fi

    # ==================================================================
    #  SOFT-TEARDOWN LOCK  (POWER_ACTION = "lock")
    # ------------------------------------------------------------------
    #  A true cryptographic lock, NOT a UI overlay:
    #    1. Kill the background watchers forked by launch_browser so they
    #       release the vault (Chromium is already gone at this point).
    #    2. Unmount the vault and `cryptsetup luksClose` it — this EVICTS
    #       the dm-crypt master key from kernel memory and removes the
    #       plaintext seed files from the namespace.
    #    3. ask systemd to restart this unit, which tears down the entire
    #       session cgroup — Chromium, X, every watcher — ANNIHILATING the V8
    #       heap (the only reliable way to clear the immutable mnemonic/
    #       passphrase strings JS cannot zero), then re-runs this script into
    #       the native zenity unlock prompt. (exec is the fallback.)
    #  This branch never returns; it always restarts or halts safely — it never
    #  powers the machine off.
    # ==================================================================
    #  "passphrase" (Device Options → Change Master Passphrase) locks the same
    #  way, then the re-exec'd run shows change-passphrase before the unlock
    #  prompt (SAFEKEEP_CHANGE_PASSPHRASE=1, see UNLOCK THE VAULT below).
    #  "securitykey" (Device Options → Security Keys) likewise runs
    #  manage-security-key (SAFEKEEP_MANAGE_SECURITY_KEYS=1).
    if [ "$POWER_ACTION" = "lock" ] || [ "$POWER_ACTION" = "passphrase" ] || [ "$POWER_ACTION" = "securitykey" ]; then
        echo "Lock requested ($POWER_ACTION) — evicting vault keys and restarting the session."
        if [ -w /dev/tty1 ]; then
            {
                printf '\033[2J\033[H\r'
                printf '\r\n'
                printf '    SafeKeep locked. Evicting encryption keys from memory...\r\n'
                printf '    The unlock prompt will appear in a moment.\r\n'
                printf '\r\n'
            } > /dev/tty1 2>/dev/null || true
        fi

        # Forensic trail (same as the poweroff path) before teardown.
        if mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
            cp -a /tmp/safekeep-boot.log "$DATA_MOUNT/safekeep-boot.log" 2>/dev/null || true
        fi

        # Release the vault: kill THIS script's background children (the
        # watchers). `pkill -P $$` targets children only — never this script.
        pkill -P $$ 2>/dev/null || true
        sleep 0.3
        sync

        # Unmount, then evict the LUKS key. Retry close while references drain.
        sudo umount "$VAULT_MOUNT" 2>/dev/null || sudo umount -l "$VAULT_MOUNT" 2>/dev/null || true
        for _lk in 1 2 3 4 5; do
            sudo cryptsetup close "$MAPPER_NAME" 2>/dev/null && break
            sleep 0.4
        done
        if [ -e "/dev/mapper/$MAPPER_NAME" ]; then
            echo "Lock: mapper '$MAPPER_NAME' still present after close attempts; the"
            echo "      stale-mapper guard re-closes it on the re-exec'd run before the"
            echo "      unlock prompt."
        else
            echo "Lock: vault unmounted and LUKS closed — dm-crypt key evicted."
        fi

        sync

        # ── RE-ENTRY: restart the graphical session cleanly via systemd ──
        # safekeep-boot runs BACKGROUNDED under openbox autostart, so it is NOT
        # systemd's main process. Rather than exec inside a session that another
        # diagnosis worried might be collapsing, we ask systemd to restart the
        # whole unit: it tears down the ENTIRE cgroup (Chromium, X, openbox,
        # every watcher — annihilating the V8 heap) and re-runs us from the top
        # into the native zenity unlock prompt. This is fully decoupled from the
        # X/Chromium lifecycle, so a collapsing X session cannot take it down.
        # --no-block: do not wait on our own unit (systemd kills us during the
        # stop); we then sleep until that kill arrives.
        unset EPHEMERAL_MODE

        # PRIMARY — re-exec this boot script in place. This is a plain execve():
        # it needs no polkit/login session (unlike `systemctl restart`, which is
        # refused with "Interactive authentication required" under this OS's
        # muted logind — NAutoVTs=0, KillUserProcesses=yes), it stays in the same
        # PID/cgroup, and X/openbox keep running because OPENBOX — not Chromium —
        # holds the session (Chromium is just a client that already exited). The
        # fresh run sees the vault unmounted → stale-mapper guard → native zenity
        # unlock prompt → cryptsetup open → relaunch Chromium. exec only returns
        # if it FAILS to replace the image.
        echo "Lock: re-exec'ing /usr/local/bin/safekeep-boot in place → native unlock prompt."
        if [ "$POWER_ACTION" = "passphrase" ]; then
            exec env SAFEKEEP_CHANGE_PASSPHRASE=1 /usr/local/bin/safekeep-boot
        fi
        if [ "$POWER_ACTION" = "securitykey" ]; then
            exec env SAFEKEEP_MANAGE_SECURITY_KEYS=1 /usr/local/bin/safekeep-boot
        fi
        exec /usr/local/bin/safekeep-boot

        # FALLBACK 1 — exec failed (binary missing/non-exec). Ask systemd to
        # restart the unit. May be refused by polkit under muted logind; if so it
        # returns non-zero and we fall through.
        echo "Lock: exec failed — trying systemd restart of safekeep-session.service."
        if sudo systemctl --no-block restart safekeep-session.service 2>/dev/null; then
            sleep 30          # systemd is tearing down this cgroup; wait to be killed.
            exit 0
        fi

        # FALLBACK 2 — both re-entry paths failed. The vault is ALREADY locked
        # (unmounted + LUKS closed), so the seed is safe. Do NOT power off — an
        # unexpected power-off on Lock is precisely the bug we are eliminating.
        # Tell the user to reboot and idle safely here.
        echo "Lock: re-entry failed; vault is locked (keys evicted). Halting safely — NO poweroff."
        export DISPLAY="${DISPLAY:-:0}"
        export XAUTHORITY="${XAUTHORITY:-/root/.Xauthority}"
        zenity --info --width=480 --timeout=60 --title="SafeKeep Locked" \
            --text="The vault is locked and its encryption keys have been evicted from memory.\n\nPlease reboot the device to start a new session." 2>/dev/null || true
        exec sleep infinity
    fi

    # ------------------------------------------------------------------
    # tty1 SHUTDOWN SPLASH — raw-TTY safe
    # ------------------------------------------------------------------
    # At this point X is about to exit and tty1 becomes the visible
    # console again. On the raw Linux VT, `onlcr` is often disabled by
    # whatever previously owned the terminal, so a plain `echo` (\n
    # only) produces the classic "staircase effect" — each line is
    # printed one row down but at the SAME column as the previous line
    # ended, slanting the logo across the screen.
    #
    # We defeat this by emitting every line through `printf '%s\r\n'`,
    # which sends an explicit Carriage Return *and* Line Feed so the
    # cursor unconditionally returns to column 0 before the next line.
    # Matches the boot-splash rendering path at the top of this file.
    # ------------------------------------------------------------------
    if [ -w /dev/tty1 ]; then
        # Pick the splash sub-title based on the requested action.
        if [ "$POWER_ACTION" = "reboot" ]; then
            _SKB_BYE_HEADLINE="Session ended. Restarting..."
        else
            _SKB_BYE_HEADLINE="Session ended. Powering off..."
        fi
        # X is on vt7 (safekeep-session.service) and is still the visible
        # console here, so text written to tty1 would never be seen before
        # the power-off. Bring tty1 to the front first.
        chvt 1 2>/dev/null || true
        {
            printf '\033[2J\033[H\r'
            skb_logo
            printf '\r\n'
            # Subtitle printed separately so we can interpolate the action.
            skb_tagline "$_SKB_BYE_HEADLINE"
            printf '\033[90m%s\033[0m\r\n' "                 Destroying all temporary session data in RAM."
            printf '\r\n\r\n'
        } > /dev/tty1 2>/dev/null || true
        # Leave it on screen for a moment: with 1-second stop timeouts the
        # power-off itself is over almost at once.
        sleep 1.5
    fi

    # Dispatch: reboot or poweroff based on the user's dashboard selection.
    if [ "$POWER_ACTION" = "reboot" ]; then
        printf 'Chromium closed. Rebooting to destroy RAM contents...\r\n'
        sudo reboot
    else
        printf 'Chromium closed. Powering off to destroy RAM contents...\r\n'
        sudo poweroff
    fi
}

# Still unlocked from a previous run? Nothing reaches this point with the vault
# open on purpose: Lock unmounts it before re-running this script, and first
# setup mounts it further down. So the last session ended without locking:
# the session crashed and systemd restarted it (Restart=on-failure). Lock it
# now and ask for the passphrase again, rather than reopen the vault for
# whoever is at the computer.
if mountpoint -q "$VAULT_MOUNT" 2>/dev/null; then
    echo "Vault still mounted from a session that ended without locking — locking it before the unlock prompt."
    sync
    sudo umount "$VAULT_MOUNT" 2>/dev/null || sudo umount -l "$VAULT_MOUNT" 2>/dev/null || true
    for _lk in 1 2 3 4 5; do
        sudo cryptsetup close "$MAPPER_NAME" 2>/dev/null && break
        sleep 0.4
    done
    if mountpoint -q "$VAULT_MOUNT" 2>/dev/null; then
        # Can't lock it: don't hand the open vault to the browser. Halt
        # where nothing can read it; a restart clears it.
        echo "ERROR: the vault from the last session couldn't be unmounted. Halting; restart the computer."
        export DISPLAY="${DISPLAY:-:0}"
        export XAUTHORITY="${XAUTHORITY:-/root/.Xauthority}"
        zenity --error --width=480 --title="SafeKeep" \
            --text="SafeKeep closed unexpectedly and couldn't lock the vault on its own.\n\nPlease restart the computer." 2>/dev/null || true
        exec sleep infinity
    fi
fi

# ── Soft-lock teardown safety net ──
# An in-session lock (POWER_ACTION=lock) unmounts the vault and closes the LUKS
# mapper, then exits so systemd restarts us here. If the mapper was briefly busy
# and the close didn't complete before the cgroup was torn down, the mapper node
# can linger. `cryptsetup open` fails if the mapper name already exists, so close
# any stale mapper now — BEFORE the unlock flow re-opens it.
if ! mountpoint -q "$VAULT_MOUNT" 2>/dev/null && [ -e "/dev/mapper/$MAPPER_NAME" ]; then
    echo "Stale LUKS mapper '$MAPPER_NAME' present without a mount — closing before unlock."
    sudo cryptsetup close "$MAPPER_NAME" 2>/dev/null || true
fi

# Find the data partition
DATA_PART=$(blkid -L "$DATA_LABEL" 2>/dev/null || true)

if [ -z "$DATA_PART" ]; then
    zenity --error --title="SafeKeep Boot Error" --width=400 \
        --text="No writable storage partition found (label: $DATA_LABEL).\n\nThe USB drive may not have been prepared correctly.\nPlease re-flash from your build machine."
    exit 1
fi

# -------------------------------------------------------------------
# FACTORY RESET COMPLETION — LUKS HEADER DESTRUCTION (Phase 2)
# -------------------------------------------------------------------
# If a previous session initiated a Factory Reset, the Wipe Watcher
# wrote a .wipe_pending flag to the persistent data partition. We now
# complete the wipe by destroying the LUKS vault entirely.
#
# CRITICAL: This block handles its OWN data partition mounting.
# It does NOT rely on any prior mount — the earlier mount may fail
# silently (no set -e), leaving $DATA_MOUNT pointing at the casper
# overlay tmpfs where .wipe_pending is invisible. To guarantee
# detection, Phase 2 mounts the partition independently and verifies
# every step with diagnostic logging.
#
# WHY TWO PHASES?
#   Phase 1 (previous session): Best-effort file deletion + flag write.
#     The wipe watcher deletes master-seed.json, codex/, passphrases/,
#     and signals the browser. But this can be interrupted by poweroff,
#     and shred is ineffective on SSDs due to wear leveling.
#
#   Phase 2 (this boot): Cryptographic destruction. We overwrite the
#     LUKS header with zeros, destroying all keyslots. Without the
#     keyslots the volume master key is unrecoverable — the remaining
#     ciphertext is random noise. Then we delete the vault file and
#     the setup marker, and fall through to first-boot setup below in
#     this same boot.
#
# This guarantees data destruction even if Phase 1 was incomplete.
# -------------------------------------------------------------------
echo ""
echo "=== Phase 2 Factory Reset Check ==="
echo "DATA_PART=$DATA_PART  DATA_MOUNT=$DATA_MOUNT"

# Phase 2 mounts the data partition ITSELF — do not trust earlier mount.
sudo mkdir -p "$DATA_MOUNT"
if ! mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
    echo "Phase 2: data partition not yet mounted, mounting $DATA_PART → $DATA_MOUNT"
    if sudo mount "$DATA_PART" "$DATA_MOUNT"; then
        echo "Phase 2: mount succeeded"
    else
        echo "Phase 2: WARNING — mount failed (exit $?), trying with fsck first..."
        sudo fsck.ext4 -y "$DATA_PART" 2>&1 || true
        sudo mount "$DATA_PART" "$DATA_MOUNT" || echo "Phase 2: mount STILL failed after fsck"
    fi
else
    echo "Phase 2: data partition already mounted at $DATA_MOUNT"
fi

# Diagnostic: show mount status and directory contents
echo "Phase 2: mountpoint check = $(mountpoint "$DATA_MOUNT" 2>&1)"
echo "Phase 2: ls $DATA_MOUNT = $(ls -la "$DATA_MOUNT" 2>&1 | head -10)"

# Early boot log (Dec 2026). The log used to be saved to the data partition
# only at shutdown and a few other moments, so a boot that hung before the
# dashboard left no trace at all. Keep the previous session's log as
# safekeep-boot.prev.log, then save this session's now and every 30 s for
# its first 10 minutes. Read it from another computer: safekeep-data
# partition, safekeep-boot.log. The log holds no secrets (it never has).
if mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
    if [ -f "$DATA_MOUNT/safekeep-boot.log" ]; then
        mv -f "$DATA_MOUNT/safekeep-boot.log" "$DATA_MOUNT/safekeep-boot.prev.log" 2>/dev/null || true
    fi
    (
        for _skb_i in $(seq 1 21); do
            if mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
                cp /tmp/safekeep-boot.log "$DATA_MOUNT/safekeep-boot.log" 2>/dev/null && sync -f "$DATA_MOUNT/safekeep-boot.log" 2>/dev/null
            fi
            [ "$_skb_i" -lt 21 ] && sleep 30
        done
    ) &
    echo "Early boot log: saving to $DATA_MOUNT/safekeep-boot.log every 30 s for 10 minutes"
fi

WIPE_PENDING="$DATA_MOUNT/.wipe_pending"
echo "Phase 2: checking for $WIPE_PENDING"
echo "Phase 2: [ -f $WIPE_PENDING ] = $([ -f "$WIPE_PENDING" ] && echo TRUE || echo FALSE)"

if [ -f "$WIPE_PENDING" ]; then
    echo ""
    echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
    echo "!! FACTORY RESET DETECTED — DESTROYING VAULT    !!"
    echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
    echo ""
    echo "Phase 2: flag contents: $(cat "$WIPE_PENDING")"

    # 1) Force-unmount the vault (should not be mounted, but be safe)
    sudo umount -l "$VAULT_MOUNT" 2>/dev/null || true

    # 2) Close the LUKS mapping if open
    sudo cryptsetup close "$MAPPER_NAME" 2>/dev/null || true

    # 3) Detach any loop device for the vault file
    VAULT_PATH="$DATA_MOUNT/$VAULT_FILE"
    echo "Phase 2: vault file path = $VAULT_PATH"
    echo "Phase 2: vault file exists = $([ -f "$VAULT_PATH" ] && echo YES || echo NO)"

    if [ -f "$VAULT_PATH" ]; then
        WIPE_LOOP=$(losetup -j "$VAULT_PATH" 2>/dev/null | awk -F: '{print $1}' | head -1 || true)
        if [ -n "$WIPE_LOOP" ]; then
            echo "Phase 2: detaching loop device $WIPE_LOOP"
            sudo losetup -d "$WIPE_LOOP" 2>/dev/null || true
        fi

        # 4) Overwrite the LUKS header with zeros (cryptographic kill).
        #    The LUKS2 header is typically 16MB. Zeroing this region
        #    destroys all keyslots — the volume master key cannot be
        #    derived, and the entire encrypted payload is unrecoverable.
        echo "Phase 2: zeroing LUKS header (16MB)..."
        sudo dd if=/dev/zero of="$VAULT_PATH" bs=1M count=16 conv=notrunc 2>&1
        echo "Phase 2: LUKS header destroyed"

        # 5) Delete the vault file entirely
        sudo rm -f "$VAULT_PATH"
        echo "Phase 2: vault file deleted = $([ ! -f "$VAULT_PATH" ] && echo YES || echo NO)"
    else
        echo "Phase 2: WARNING — vault file not found at $VAULT_PATH (may already be gone)"
    fi

    # 6) Remove the setup marker → first-boot setup will run next
    sudo rm -f "$DATA_MOUNT/$SETUP_MARKER"
    echo "Phase 2: setup marker removed"

    # 7) Remove the wipe-pending flag
    sudo rm -f "$WIPE_PENDING"
    echo "Phase 2: wipe_pending flag removed"

    # 8) Sync, notify the user, and go straight on to first-boot setup.
    #    No reboot: Phase 1 already rebooted (so RAM from the old session
    #    is gone), the mapper and loop device are released above, and the
    #    marker is gone, so the STEP 2 check below runs setup-vault in
    #    this same boot.
    sync
    echo "Phase 2: COMPLETE — continuing to first-boot setup (no reboot)"

    zenity --info --title="Factory Reset Complete" --width=400 \
        --text="All vault data has been cryptographically destroyed.\n\nNext, set up a new encrypted vault.\n\nClick OK to continue." 2>/dev/null || true
else
    echo "Phase 2: no .wipe_pending flag found — normal boot continues"
fi
echo "=== End Phase 2 Check ==="
echo ""

# Mount the data partition for subsequent checks (may already be mounted by Phase 2 block above)
if ! mountpoint -q "$DATA_MOUNT" 2>/dev/null; then
    sudo mkdir -p "$DATA_MOUNT"
    sudo mount "$DATA_PART" "$DATA_MOUNT" || echo "WARNING: data partition mount failed"
fi

# -------------------------------------------------------------------
# STEP 2: FIRST-TIME SETUP OR UNLOCK
# -------------------------------------------------------------------

# --- State Lock Check ---
# The .setup_complete marker on the data partition tells us whether
# first-boot initialization (vault creation) has been completed.
# If the marker is MISSING, we run setup-vault, which sets the
# passphrase, creates the encrypted vault and writes the marker.
if [ ! -f "$DATA_MOUNT/$SETUP_MARKER" ]; then
    # ---- FIRST BOOT: Full initialization required ----
    echo "First boot detected (no .setup_complete marker). Starting initialization..."
    sudo umount "$DATA_MOUNT" 2>/dev/null || true

    # setup-vault ends one of three ways:
    #   - exit 0 after creating the vault: the user chose "Continue now".
    #     We fall through to the normal unlock prompt below — no restart.
    #   - "Shut down to copy a backup": it powers off and fences itself
    #     with `exec sleep infinity`, so control never returns here.
    #   - non-zero: canceled or failed.
    SETUP_EXIT=0
    setup-vault || SETUP_EXIT=$?
    echo "setup-vault exited with code $SETUP_EXIT"

    # Re-mount and check if the vault was at least created.
    if ! mountpoint -q "$DATA_MOUNT"; then
        sudo mount "$DATA_PART" "$DATA_MOUNT" || {
            zenity --error --text="Cannot re-mount data partition after setup." 2>/dev/null || true
            exit 1
        }
    fi

    # ---- Defense-in-depth shutdown fence ----
    # Marker present + exit 0 = vault created and the user chose
    # "Continue now": go on to unlock. Marker present + any other exit
    # means setup-vault stopped unexpectedly after creating the vault —
    # possibly with a poweroff already in flight. Do NOT fall through to
    # the unlock-vault block, which would flash the "Unlock Vault" dialog
    # during the ~10s shutdown window.
    if [ -f "$DATA_MOUNT/$SETUP_MARKER" ] && [ "$SETUP_EXIT" -ne 0 ]; then
        echo "Setup marker present but setup-vault exited $SETUP_EXIT — a shutdown may be pending. Halting to avoid unlock-vault fall-through."
        sync
        exec sleep infinity
    fi

    # setup-vault no longer gives up when the user cancels (it asks to go
    # back or shut down), so this is a real failure, such as no room for
    # the vault. Shut down rather than leave a black screen: setup starts
    # again at the next power-on.
    if [ ! -f "$DATA_MOUNT/$VAULT_FILE" ]; then
        zenity --warning --title="Setup Incomplete" --width=400 \
            --text="First-boot setup was not completed.\n\nSafeKeep cannot start without an encrypted vault.\n\nClick OK to shut down, then power on to try again." || true
        sudo umount "$DATA_MOUNT" 2>/dev/null || true
        sync
        sudo systemctl poweroff 2>/dev/null || sudo poweroff || true
        exec sleep infinity
    fi
fi

# ---- UNLOCK THE VAULT ----
# Check if already unlocked (setup-vault might have left it open)
if mountpoint -q "$VAULT_MOUNT" 2>/dev/null; then
    echo "Vault mounted after setup. Proceeding..."
else
    # Retry loop: unlock-vault now handles wrong-password retries internally
    # (infinite loop with zenity prompts). It only exits with:
    #   0 = vault unlocked and mounted
    #   1 = fatal error (no partition, no vault file, loop device failure)
    #   2 = user explicitly canceled (clicked X on method-choice dialog)
    #   3 = user chose a temporary (RAM-only) session
    #   4 = Auto-Off: the prompt sat idle for the Auto-Off time → power off
    #
    # We still wrap this in a loop so that if the user cancels (exit 2),
    # we give them one more chance rather than halting immediately.

    # ---- CHANGE MASTER PASSPHRASE (Device Options) ----
    # The session locked for it (POWER_ACTION=passphrase): change-passphrase
    # asks for the current and new passphrase in native dialogs and runs
    # luksChangeKey. Whatever happens (changed, kept or failed), the normal
    # unlock prompt follows, and opening the vault there proves the result.
    if [ "${SAFEKEEP_CHANGE_PASSPHRASE:-}" = "1" ]; then
        unset SAFEKEEP_CHANGE_PASSPHRASE
        if [ -x /usr/local/bin/change-passphrase ]; then
            CHANGE_EXIT=0
            change-passphrase || CHANGE_EXIT=$?
            echo "change-passphrase exited with code $CHANGE_EXIT"
        fi
    fi

    # ---- SECURITY KEYS (Device Options) ----
    # The same, for POWER_ACTION=securitykey: manage-security-key adds,
    # renames or removes security keys, or removes or adds the Master
    # Passphrase (SECURITY_KEY_DESIGN.md). The unlock prompt follows.
    if [ "${SAFEKEEP_MANAGE_SECURITY_KEYS:-}" = "1" ]; then
        unset SAFEKEEP_MANAGE_SECURITY_KEYS
        if [ -x /usr/local/bin/manage-security-key ]; then
            MANAGE_EXIT=0
            manage-security-key || MANAGE_EXIT=$?
            echo "manage-security-key exited with code $MANAGE_EXIT"
        fi
    fi

    UNLOCK_ATTEMPT=0

    while ! mountpoint -q "$VAULT_MOUNT" 2>/dev/null; do
        UNLOCK_ATTEMPT=$((UNLOCK_ATTEMPT + 1))
        echo "Unlock attempt $UNLOCK_ATTEMPT (unlimited retries)..."

        # unlock-vault handles its own data partition mounting, so unmount first
        sudo umount "$DATA_MOUNT" 2>/dev/null || true

        # Run unlock-vault and capture its exit code
        [ "$UNLOCK_ATTEMPT" = 1 ] && sk_mark "unlock prompt about to show"
        UNLOCK_EXIT=0
        unlock-vault || UNLOCK_EXIT=$?

        if [ "$UNLOCK_EXIT" -eq 0 ]; then
            # Success — verify the mount landed at our hardcoded path
            if mountpoint -q "$VAULT_MOUNT" 2>/dev/null; then
                echo "Vault unlocked successfully."
                sk_mark "vault unlocked"
                break
            else
                echo "Warning: unlock-vault exited 0 but vault not at $VAULT_MOUNT"
            fi
        elif [ "$UNLOCK_EXIT" -eq 2 ]; then
            # Non-fatal: user canceled the method-choice dialog.
            # Loop back — they might have fat-fingered the X button.
            echo "User canceled unlock dialog. Retrying..."
            continue
        elif [ "$UNLOCK_EXIT" -eq 4 ]; then
            # Auto-Off: the unlock prompt sat idle for the Auto-Off time
            # (Settings → Idle Timers). Nothing is unlocked; power off,
            # which also clears RAM.
            echo "Auto-Off: unlock prompt idle — powering off."
            printf 'No activity — SafeKeep is turning off (Auto-Off).\r\n' > /dev/tty1 2>/dev/null || true
            sync
            sudo poweroff
            sleep 60
            exit 0
        elif [ "$UNLOCK_EXIT" -eq 3 ]; then
            # ---- EPHEMERAL BOOT PATH ----
            # User chose "Boot Ephemeral (RAM Only)" at the zenity prompt.
            # Skip vault decryption entirely. The vault stays sealed; boot.html
            # runs RAM-only via #ephemeral=true (hash fragment — see the
            # LAUNCH_URL construction block for why we MUST NOT use "?"
            # on file:/// URIs). This is the ONE code path where we
            # intentionally break out of this loop without a mounted
            # vault — the final mountpoint check below is bypassed by the
            # EPHEMERAL_MODE flag.
            EPHEMERAL_MODE=1
            echo "TEMPORARY SESSION BOOT: user selected RAM-only mode. Vault remains locked."
            break
        else
            # Fatal error (exit 1) — no point retrying
            zenity --error --title="Unlock Failed" --width=400 \
                --text="A fatal error occurred during vault unlock.\n\nSafeKeep cannot start. Please restart and try again." 2>/dev/null || true
            exit 1
        fi
    done

    # Final safety check: vault MUST be at our path — EXCEPT in ephemeral mode,
    # where we deliberately never unlocked the vault. The browser will operate
    # entirely in RAM, so a missing mountpoint here is the expected state.
    if [ "$EPHEMERAL_MODE" != "1" ] && ! mountpoint -q "$VAULT_MOUNT" 2>/dev/null; then
        zenity --warning --title="Vault Locked" --width=400 \
            --text="The vault was not unlocked.\n\nSafeKeep cannot start without access to the encrypted vault.\nPlease restart and try again." 2>/dev/null || true
        exit 1
    fi
fi

# -------------------------------------------------------------------
# STEP 3: LAUNCH BROWSER
# -------------------------------------------------------------------
launch_browser
