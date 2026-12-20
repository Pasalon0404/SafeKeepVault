#!/bin/bash
set -e
# pipefail catches silent failures in command pipelines like
#   curl ... | gpg --dearmor --output ...
# Without pipefail, only the LAST command's exit status is observed,
# so a curl failure that produces empty output but exits 0 (e.g. a
# 200 with empty body, or content rejected by --fail) followed by a
# "successful" gpg --dearmor on empty input would be invisible. With
# pipefail, the pipeline returns the first non-zero exit code in the
# chain, and `set -e` aborts the build immediately. Layered with the
# explicit fingerprint check below, this gives us two independent
# safeguards against shipping an image with a broken PPA bootstrap.
set -o pipefail

echo "Starting chroot configuration..."
export DEBIAN_FRONTEND=noninteractive
export LC_ALL=C

# ============================================================================
# BUILD-ONLY APT RESILIENCE — survive flaky / cellular / hotspot networks
# ============================================================================
# apt's defaults assume a fast, stable connection: 3 retries with a ~30
# second per-request timeout. On cellular hotspots and corporate firewalls
# that aggressively rate-limit specific Canonical IPs (we've hit this on
# api.launchpad.net, keyserver.ubuntu.com:11371, and now
# ppa.launchpadcontent.net within the same project), 3-with-30s isn't
# enough — apt logs "connection timed out" after 3 quick attempts and
# the whole `apt-get install` aborts even though the underlying
# connection would have eventually worked. The build then dies in
# Phase 3 and we've wasted 10+ minutes on the chroot setup.
#
# We bump retries to 10 and the connection timeout to 120s for HTTP/HTTPS.
# DNS round-robin can also help: when apt retries against a hostname with
# multiple A records, the resolver may rotate to a different IP that the
# hotspot doesn't have on its block list. 10 attempts gives the resolver
# enough rotations to find a working IP before giving up.
#
# This config lives at /etc/apt/apt.conf.d/99-build-resilience inside the
# chroot for the duration of the build. We could revert it before squashfs
# compression for purity, but leaving it in the final image is harmless —
# users on the live boot only run apt during emergency recovery (the
# kiosk doesn't auto-update), and a more-patient apt is strictly better
# than a less-patient one. So we just install it once and leave it.
mkdir -p /etc/apt/apt.conf.d
cat > /etc/apt/apt.conf.d/99-build-resilience << 'APT_EOF'
Acquire::Retries "10";
Acquire::http::Timeout "120";
Acquire::https::Timeout "120";
APT_EOF
echo "apt resilience config installed: 10 retries, 120s timeout."

echo "ubuntu-safekeep" > /etc/hostname

cat > /etc/hosts << 'EOF'
127.0.0.1 localhost
127.0.1.1 ubuntu-safekeep
::1 localhost ip6-localhost ip6-loopback
EOF

echo "Adding repositories..."
apt-get update
apt-get install -y software-properties-common curl gnupg

# universe is an official Ubuntu component (not a third-party PPA), so
# add-apt-repository can enable it via a simple sources.list rewrite —
# no Launchpad API call, no GPG keyserver fetch, no network roundtrip
# beyond the Ubuntu archive itself. Safe to keep as-is.
add-apt-repository -y universe

# Ubuntu's security fixes and updates. debootstrap sets up only the
# release's original packages (Ubuntu 24.04 as of April 2024), so until
# Nov 2026 the image never got a fix: kernel 6.8.0-31, the April 2024
# OpenSSL, 7-Zip, cryptsetup and so on. Every package now comes at its
# latest 24.04 version, including the kernel (signed by Canonical as
# before, so Secure Boot is unchanged). The versions are listed in
# casper/filesystem.manifest; build.sh checks nothing is left to update.
. /etc/os-release
cat > /etc/apt/sources.list << APTSRC_EOF
deb http://archive.ubuntu.com/ubuntu ${VERSION_CODENAME} main universe
deb http://archive.ubuntu.com/ubuntu ${VERSION_CODENAME}-updates main universe
deb http://security.ubuntu.com/ubuntu ${VERSION_CODENAME}-security main universe
APTSRC_EOF
rm -f /etc/apt/sources.list.d/ubuntu.sources
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get -y -o Dpkg::Options::=--force-confold full-upgrade
echo "Ubuntu sources: ${VERSION_CODENAME}, -updates and -security; base packages upgraded."

# ============================================================================
# xtradeb/apps PPA — direct-write bootstrap (replaces add-apt-repository)
# ============================================================================
# add-apt-repository -y ppa:xtradeb/apps does two network operations in
# sequence that fail on restrictive networks:
#
#   1. python-launchpadlib calls api.launchpad.net to validate PPA
#      metadata. On networks with a black-holed IPv6 path this raises
#      `TimeoutError: [Errno 110]` after ~2 minutes.
#   2. gpg --recv-keys fetches the PPA signing key from
#      keyserver.ubuntu.com. By default GPG uses the HKP protocol on
#      TCP port 11371, which is blocked on most cellular hotspots and
#      many corporate firewalls (which permit only 80/443/53 outbound).
#
# We replace it with three direct-write steps that go entirely over
# HTTPS-on-443 (which works on every network where ubuntu archive
# downloads work) and never depend on either Launchpad's REST API or
# the HKP keyserver protocol:
#
#   • curl the ASCII-armored key from keyserver.ubuntu.com over HTTPS
#   • verify the downloaded key's fingerprint before trusting it
#   • write /etc/apt/trusted.gpg.d/xtradeb-apps.gpg and the matching
#     /etc/apt/sources.list.d/xtradeb-apps.list directly
#
# The fingerprint check is critical: if a future keyserver compromise
# or DNS hijack ever returns a different key, the build aborts before
# the bad key reaches the trusted-keys directory.
#
# Reference: https://launchpad.net/~xtradeb/+archive/ubuntu/apps
#   PPA owner team:  xtradeb
#   PPA name:        apps
#   GPG long key ID: 82BB6851C64F6880
# ============================================================================

# ============================================================================
# Package: ungoogled-chromium (OpenSUSE Build Service)
# ============================================================================
# We use OBS because Canonical's Launchpad PPA infrastructure frequently 
# drops packets or blackholes routes to specific ISPs, causing the build 
# to fail randomly. OBS runs on a globally distributed, highly reliable CDN.



echo "Installing kernel, display server, and base tools..."
apt-get update
apt-get install -y --no-install-recommends \
    linux-image-generic \
    linux-headers-generic \
    initramfs-tools \
    casper \
    xserver-xorg \
    xserver-xorg-video-all \
    xserver-xorg-input-all \
    xinit \
    xfonts-base \
    openbox \
    xterm \
    parted \
    zenity \
    zbar-tools \
    qrencode \
    gdisk \
    cryptsetup \
    exfatprogs \
    p7zip-full \
    dbus-x11 \
    psmisc \
    dunst \
    adwaita-icon-theme \
    shared-mime-info \
    gvfs \
    gvfs-daemons \
    udisks2 \
    udev \
    xclip \
    xsel \
    tint2 \
    xdotool \
    pcmanfm \
    autocutsel \
    util-linux \
    x11-xserver-utils \
    python3-xdg \
    python3-fido2

# Security keys (SECURITY_KEY_DESIGN.md): safekeep-fido2.py talks to a FIDO2
# key with Yubico's python-fido2, from Ubuntu's archive (1.1.2 in 24.04).
python3 -I -c "import fido2.hid, fido2.ctap2, fido2.ctap2.pin, fido2.ctap2.extensions" \
    || { echo "FATAL: the security key library (python3-fido2) failed to import"; exit 1; }
[ -f /usr/lib/udev/rules.d/60-fido-id.rules ] \
    || { echo "FATAL: udev's 60-fido-id.rules is missing (security keys need it)"; exit 1; }

# ============================================================================
# Coldcard USB signing library (ckcc-protocol), hash-pinned
# ============================================================================
# Installed into its own environment, /opt/safekeep-ckcc — deliberately NOT
# under /opt/safekeep, which quick-update.sh deletes and recreates.
# Every file is checked against the SHA-256 in config/ckcc-requirements.txt;
# pip refuses anything that does not match. pyaes ships only as source, so
# a pinned setuptools is installed first and pyaes is built without fetching
# any unpinned build tools (--no-build-isolation).
echo "Installing Coldcard USB support (hash-pinned)..."
apt-get install -y --no-install-recommends python3-venv
python3 -m venv /opt/safekeep-ckcc
/opt/safekeep-ckcc/bin/pip install --no-cache-dir --require-hashes --only-binary=:all: \
    -r /ckcc-build-requirements.txt
/opt/safekeep-ckcc/bin/pip install --no-cache-dir --require-hashes --no-build-isolation \
    -r /ckcc-requirements.txt
/opt/safekeep-ckcc/bin/python3 -c "import hid, ckcc.client, ckcc.protocol" \
    || { echo "FATAL: Coldcard library failed to import"; exit 1; }
echo "Coldcard USB support installed."

# ============================================================================
# Trezor USB signing library (Bitcoin Core's HWI), hash-pinned
# ============================================================================
# Own environment, /opt/safekeep-hwi (not under /opt/safekeep, which
# quick-update.sh deletes). Every file is checked against the SHA-256 in
# config/hwi-requirements.txt. pyaes ships only as source, so the same pinned
# setuptools as above is installed first and pyaes is built with
# --no-build-isolation. libusb-1.0-0 is needed to reach the Trezor One over
# WebUSB. HWI's simulator (UDP) probe is switched off by safekeep-trezor.py.
echo "Installing Trezor USB support (hash-pinned)..."
apt-get install -y --no-install-recommends libusb-1.0-0
python3 -m venv /opt/safekeep-hwi
/opt/safekeep-hwi/bin/pip install --no-cache-dir --require-hashes --only-binary=:all: \
    -r /ckcc-build-requirements.txt
/opt/safekeep-hwi/bin/pip install --no-cache-dir --require-hashes --no-build-isolation \
    -r /hwi-requirements.txt
/opt/safekeep-hwi/bin/python3 -c "import usb1, hwilib.commands, hwilib.devices.trezor; usb1.USBContext().open()" \
    || { echo "FATAL: Trezor library failed to import"; exit 1; }
rm -f /ckcc-requirements.txt /ckcc-build-requirements.txt /hwi-requirements.txt
echo "Trezor USB support installed."

echo "Installing Chromium..."

# ============================================================================
# Package: ungoogled-chromium (xtradeb/apps PPA)
# ============================================================================
# After three iterations we found that the xtradeb/apps PPA does NOT
# publish a `chromium` or `chromium-browser` package on Ubuntu noble.
# It publishes under the distinct name `ungoogled-chromium`. This
# matters because:
#
#   • `ungoogled-chromium` does not exist anywhere in Canonical's
#     official repositories. There is no name collision with the
#     snap-transitional `chromium-browser` shim, so we don't need
#     /etc/apt/preferences.d pinning at all — apt has exactly one
#     candidate package and picks it unambiguously.
#
#   • The binary is installed at /usr/bin/ungoogled-chromium and is
#     a real native build (the upstream open-source Chromium codebase
#     with Google services / telemetry stripped). For the SafeKeep
#     kiosk this is actually a stronger choice than vanilla Chromium:
#     no calls home, no auto-updates, no remote services.
#
# Earlier builds tried `chromium-browser` against pinning, but apt
# silently fell back to Canonical's snap shim because the pin was
# scoped to a package name xtradeb doesn't ship. The pin file is
# deleted entirely now — there's nothing to pin against, and a
# leftover preferences.d entry would be dead weight inside the
# squashfs that someone could trip over later.

echo "Installing AppImage prerequisites and browser shared libraries..."
apt-get install -y wget curl ca-certificates jq \
    libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libdrm2 \
    libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libgbm1 \
    libasound2t64 libpango-1.0-0 libcairo2 libxshmfence1 libgl1-mesa-dri

# Sound support. SafeKeep runs no sound server (no PulseAudio/PipeWire
# daemons); Chromium talks to ALSA directly. alsa-utils supplies amixer/aplay
# so safekeep-boot.sh can unmute the card and pick the speakers at boot.
# firmware-sof-signed is needed by newer Intel laptops' sound DSP; optional.
echo "Installing sound support (ALSA volume tools + laptop sound firmware)..."
apt-get install -y alsa-utils
apt-get install -y firmware-sof-signed || echo "  Note: firmware-sof-signed not available, skipping (older laptops do not need it)."

# ============================================================================
# Chromium is pinned (SafeKeep hardening)
# ----------------------------------------------------------------------------
# Every release ships the exact browser that was tested on a stick, not
# "whatever GitHub served at build time": a newer Chromium can change or drop
# things the kiosk relies on (Chrome 137 dropped --load-extension, which the
# quiet-downloads extension uses). The build downloads this release's file
# directly and stops if its SHA-256 differs, or if the installed browser
# reports a different version.
#
# To move to a newer Chromium (PROJECT_NOTES.md, "Updating Chromium"): pick
# the release, check its SHA-256, build with both overrides and test on a
# stick, then change the two defaults below in a PR:
#   sudo UC_PIN_TAG=<tag> UC_EXPECTED_SHA256=<sha256> bash build.sh
# UC_ALLOW_UNPINNED=1 builds from the latest release instead (to try one
# out); its image must not be released.
# ============================================================================
UC_PIN_TAG_DEFAULT="155.0.8059.84-1"
UC_EXPECTED_SHA256_DEFAULT="b90f11bdad66a4b85e7b0235a6e0cb2034e284f26ff091eb974fc8f6f6602e68"
UC_PIN_TAG="${UC_PIN_TAG:-$UC_PIN_TAG_DEFAULT}"
UC_EXPECTED_SHA256="${UC_EXPECTED_SHA256:-$UC_EXPECTED_SHA256_DEFAULT}"
UC_REPO="https://github.com/ungoogled-software/ungoogled-chromium-portablelinux"

if [ "${UC_ALLOW_UNPINNED:-}" = "1" ]; then
    echo "  ###########################################################" >&2
    echo "  # UC_ALLOW_UNPINNED=1: building with the LATEST Chromium." >&2
    echo "  # Do not release this image." >&2
    echo "  ###########################################################" >&2
    APPIMAGE_URL=$(curl -s "https://api.github.com/repos/ungoogled-software/ungoogled-chromium-portablelinux/releases/latest" \
        | grep "browser_download_url.*x86_64\.AppImage\"" | cut -d '"' -f 4 | head -n 1)
    UC_PIN_TAG=""
    UC_EXPECTED_SHA256=""
else
    if [ -z "$UC_PIN_TAG" ] || ! [[ "$UC_EXPECTED_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
        echo "ERROR: Chromium must be pinned: UC_PIN_TAG and a 64-hex UC_EXPECTED_SHA256." >&2
        exit 1
    fi
    echo "Fetching pinned ungoogled-chromium $UC_PIN_TAG..."
    APPIMAGE_URL="$UC_REPO/releases/download/$UC_PIN_TAG/ungoogled-chromium-$UC_PIN_TAG-x86_64.AppImage"
fi

if [ -z "$APPIMAGE_URL" ]; then
    echo "ERROR: Failed to find the Chromium AppImage URL." >&2
    exit 1
fi

echo "Downloading ungoogled-chromium AppImage..."
if ! wget -q --show-progress -O /tmp/uc.AppImage "$APPIMAGE_URL"; then
    echo "ERROR: Chromium download failed: $APPIMAGE_URL" >&2
    rm -f /tmp/uc.AppImage
    exit 1
fi

# --- Integrity gate: verify the AppImage before we trust it ---
UC_GOT_SHA256=$(sha256sum /tmp/uc.AppImage | cut -d' ' -f1)
echo "  Downloaded AppImage SHA-256: $UC_GOT_SHA256"
if [ -n "$UC_EXPECTED_SHA256" ]; then
    if [ "$UC_GOT_SHA256" != "$UC_EXPECTED_SHA256" ]; then
        echo "ERROR: AppImage SHA-256 mismatch — refusing to build a wallet OS" >&2
        echo "       around an unverified browser." >&2
        echo "         expected: $UC_EXPECTED_SHA256" >&2
        echo "         got:      $UC_GOT_SHA256" >&2
        rm -f /tmp/uc.AppImage
        exit 1
    fi
    echo "  OK: AppImage SHA-256 matches the pinned value."
fi

chmod +x /tmp/uc.AppImage

# On an arm64 build computer the chroot's programs run through QEMU, whose
# binfmt pattern needs bytes 8-10 of an x86-64 program to be zero. An
# AppImage puts its marker "AI\x02" there, so it gets "Exec format error".
# Zero those 3 bytes of this already-verified copy: the runtime finds its
# files from the rest of the header, so what it extracts is unchanged.
if [ "${BUILD_HOST_ARCH:-amd64}" != "amd64" ]; then
    printf '\0\0\0' | dd of=/tmp/uc.AppImage bs=1 seek=8 count=3 conv=notrunc status=none
fi

echo "Extracting AppImage to /opt/ungoogled-chromium..."
cd /opt
/tmp/uc.AppImage --appimage-extract > /dev/null
mv squashfs-root ungoogled-chromium
rm /tmp/uc.AppImage

echo "Creating global executable wrapper..."
cat > /usr/bin/ungoogled-chromium << 'EOF'
#!/bin/bash
exec /opt/ungoogled-chromium/AppRun --no-sandbox "$@"
EOF
chmod +x /usr/bin/ungoogled-chromium

# POST-INSTALL SANITY CHECK
if ! command -v ungoogled-chromium >/dev/null 2>&1; then
    echo "ERROR: ungoogled-chromium binary is not on PATH." >&2
    exit 1
fi

echo "Testing Chromium execution..."
# Notice we removed the /dev/null silencers so we can see actual errors
if ! UC_VERSION_LINE=$(ungoogled-chromium --version); then
    echo "ERROR: ungoogled-chromium exists but crashed on execution." >&2
    echo "Checking for missing libraries:" >&2
    # This will print exactly which library is missing if it fails again
    ldd /opt/ungoogled-chromium/chrome | grep "not found" >&2 || true
    exit 1
fi
echo "  $UC_VERSION_LINE"
# The pinned tag is "<chromium version>-<package revision>".
if [ -n "$UC_PIN_TAG" ] && [[ "$UC_VERSION_LINE" != *" ${UC_PIN_TAG%-*}"* ]]; then
    echo "ERROR: expected Chromium ${UC_PIN_TAG%-*}, got: $UC_VERSION_LINE" >&2
    exit 1
fi
# Record which browser this image has; make-update.sh prints it and treats an
# unpinned one as not for a release.
if [ -n "$UC_PIN_TAG" ]; then
    printf 'pinned %s %s\n' "$UC_PIN_TAG" "$UC_EXPECTED_SHA256" > /etc/safekeep-chromium
else
    printf 'UNPINNED %s\n' "$UC_GOT_SHA256" > /etc/safekeep-chromium
fi
echo "Chromium binary verified at: $(command -v ungoogled-chromium)"
echo "Chromium version: $(ungoogled-chromium --version)"

# ==================================================================
#  UNIVERSAL CAMERA HARDWARE SUPPORT
#  Ensures webcam QR scanning works on MacBooks, modern Intel/AMD
#  thin-and-lights, Chromebooks, and generic USB cameras.
# ==================================================================

# --- Part 1: Mac FaceTime HD Driver (DKMS) ---
# The 2015–2017 MacBook Pro uses a proprietary Broadcom PCIe camera
# (FaceTime HD) that has no mainline Linux driver. We build the
# community reverse-engineered driver via DKMS so it survives
# kernel upgrades.

echo "Installing FaceTime HD camera prerequisites..."
apt-get install -y --no-install-recommends \
    git curl xz-utils cpio kmod dkms \
    linux-headers-generic build-essential

# Both repositories are pinned to a commit and checked after download, so
# a changed or compromised upstream can't reach the image (the driver is a
# kernel module). The firmware Makefile downloads Apple's driver itself;
# extract-firmware.sh checks it and the extracted firmware against SHA-256
# hashes in this pinned commit and stops on a mismatch.
# To update: read the upstream changes, then change the commit here.
FWHD_REPO="https://github.com/patjak/facetimehd-firmware.git"
FWHD_COMMIT="961774dc3bbcb77c5b1ed257b179fb37d0d9534e"   # 2026-11-06
BCWC_REPO="https://github.com/patjak/bcwc_pcie.git"
BCWC_COMMIT="4159eef064e4170cbd94fd6c633cbd04bf589c4d"   # 2026-11-20

# fetch_pinned URL COMMIT DIR: that exact commit, or the build stops.
fetch_pinned() {
    rm -rf "$3"
    git init -q "$3"
    git -C "$3" fetch -q --depth 1 "$1" "$2"
    git -C "$3" checkout -q FETCH_HEAD
    local got
    got=$(git -C "$3" rev-parse HEAD)
    if [ "$got" != "$2" ]; then
        echo "ERROR: $1 gave commit $got, expected $2" >&2
        exit 1
    fi
    echo "  $1 at pinned commit $2"
}

echo "Building FaceTime HD firmware..."
FWHD_BUILD="/tmp/facetimehd-firmware"
fetch_pinned "$FWHD_REPO" "$FWHD_COMMIT" "$FWHD_BUILD"
cd "$FWHD_BUILD"
make
make install   # installs to /usr/lib/firmware/facetimehd/
cd /
rm -rf "$FWHD_BUILD"

echo "Building FaceTime HD kernel driver (bcwc_pcie) via DKMS..."
BCWC_BUILD="/tmp/bcwc_pcie"
fetch_pinned "$BCWC_REPO" "$BCWC_COMMIT" "$BCWC_BUILD"

# Determine the installed kernel version for DKMS registration.
# Inside the chroot we may not be running the target kernel, so
# we derive the version from the installed linux-headers package
# rather than relying on `uname -r`.
KERN_VER=$(ls /lib/modules/ | grep -E '^[0-9]+\.' | sort -V | tail -1)
DKMS_VER="1.0"
DKMS_NAME="facetimehd"
DKMS_SRC="/usr/src/${DKMS_NAME}-${DKMS_VER}"

mkdir -p "$DKMS_SRC"
cp -a "$BCWC_BUILD"/* "$DKMS_SRC"/

# Create the DKMS configuration so the driver rebuilds automatically
# whenever a new kernel is installed (e.g. during apt upgrade).
cat > "$DKMS_SRC/dkms.conf" << DKMSEOF
PACKAGE_NAME="$DKMS_NAME"
PACKAGE_VERSION="$DKMS_VER"
BUILT_MODULE_NAME[0]="facetimehd"
DEST_MODULE_LOCATION[0]="/updates"
AUTOINSTALL="yes"
MAKE[0]="make -C \${kernel_source_dir} M=\${dkms_tree}/\${PACKAGE_NAME}/\${PACKAGE_VERSION}/build"
CLEAN="make -C \${kernel_source_dir} M=\${dkms_tree}/\${PACKAGE_NAME}/\${PACKAGE_VERSION}/build clean"
DKMSEOF

dkms add -m "$DKMS_NAME" -v "$DKMS_VER"
dkms build -m "$DKMS_NAME" -v "$DKMS_VER" -k "$KERN_VER"
dkms install -m "$DKMS_NAME" -v "$DKMS_VER" -k "$KERN_VER"

rm -rf "$BCWC_BUILD"

# Auto-load facetimehd at boot and blacklist the conflicting stub driver
echo "facetimehd" >> /etc/modules
cat > /etc/modprobe.d/facetimehd.conf << 'MODEOF'
# Blacklist the generic Broadcom PCIe stub — it claims the device
# before the FaceTime HD driver can bind.
blacklist bdc_pci
MODEOF

echo "FaceTime HD driver installed via DKMS."

# --- Part 2: Modern PC & MIPI Camera Support ---
# Newer Intel thin-and-lights (11th gen+) and many Chromebooks use
# complex IPU6/MIPI camera pipelines that need extra kernel modules
# and the libcamera userspace translation layer.

echo "Installing extended kernel modules and modern camera stack..."
apt-get install -y --no-install-recommends \
    "linux-modules-extra-${KERN_VER}" \
    v4l-utils \
    libcamera-tools \
    libcamera-v4l2

echo "Modern camera support installed."

# --- Part 3: GStreamer Plugins for zbarcam ---
# zbarcam uses GStreamer to decode camera feeds. Without the right
# plugins, it fails silently on hardware-encoded video streams
# (common with MJPEG and H.264 USB cameras).

echo "Installing GStreamer plugins for zbarcam..."
apt-get install -y --no-install-recommends \
    gstreamer1.0-plugins-good \
    gstreamer1.0-plugins-bad

echo "Universal camera hardware support complete."

# ==================================================================

# ==================================================================
#  Dynamic UI scale factor — chosen at boot time by physical hardware
#
#  Replaces an earlier hardcoded `SCALE_FACTOR="2"` that was baked into
#  the image at build time. The "2" worked beautifully on 2012 Retina
#  Macs but crushed the kiosk viewport to 960x540 on a 1920x1080 ZBook
#  monitor — Chromium's --force-device-scale-factor halves the CSS-pixel
#  viewport at 2× regardless of whether the panel actually has the
#  density to justify it.
#
#  Solution: emit a small helper script that picks the right factor at
#  boot, based on the actual monitor xrandr reports. The same USB image
#  now renders correctly on both Retina/4K hosts (gets 2× → readable
#  UI) and conventional 1080p/1440p hosts (gets 1× → uncrushed layout).
#
#  Threshold: 2500 px is just above the 2304 (15" Retina), 2560 (1440p,
#  iMac 5K split-mode) lower bound and well below the 3840 (4K). A FHD
#  1920px panel falls firmly in the 1× bucket.
#
#  Fallbacks: if xrandr is missing, fails, or returns no active mode,
#  the helper emits "1". Under-scaling produces a small-but-usable UI;
#  over-scaling actively breaks the layout (the bug this exists to
#  prevent), so the safe default is 1.
# ==================================================================
echo "Installing dynamic UI scale-factor helper..."
cat > /usr/local/bin/get-safekeep-scale << 'SCALEEOF'
#!/bin/sh
# get-safekeep-scale — print Chromium --force-device-scale-factor for
# the currently-attached primary display, chosen by xrandr at boot.
#
# Output: a single digit on stdout. "2" for Retina/4K (width >= 2500
# CSS px), "1" otherwise. Always defaults to "1" on any error.
#
# Invoked from /etc/xdg/openbox/autostart (the normal-boot path that
# launches safekeep-boot → Chromium), from the SafeKeep Tools menu
# item in /etc/xdg/openbox/menu.xml, and from the safekeep-browser
# .desktop launcher (via `sh -c`).

DISPLAY="${DISPLAY:-:0}"
export DISPLAY

# Take the width of the FIRST xrandr mode marked active (`*+`). This
# is more robust than parsing "connected primary" — not every kiosk
# host explicitly designates a primary output, but `*+` is universal
# and unambiguously identifies the current active mode of each output.
WIDTH=$(xrandr 2>/dev/null \
    | awk '/\*\+/ { split($1, a, "x"); print a[1]; exit }')

# Reject empty / non-numeric — fall back to 1 (under-scale is safe;
# over-scale is the regression we're guarding against).
case "$WIDTH" in
    ''|*[!0-9]*)
        echo 1
        exit 0
        ;;
esac

if [ "$WIDTH" -ge 2500 ]; then
    echo 2
else
    echo 1
fi
SCALEEOF
chmod +x /usr/local/bin/get-safekeep-scale

echo "Configuring Openbox application rules and shortcuts..."
mkdir -p /etc/xdg/openbox

cat > /etc/xdg/openbox/rc.xml << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<openbox_config xmlns="http://openbox.org/3.4/config">
  <keyboard>
    <keybind key="A-F4"><action name="Close"/></keybind>
    <keybind key="A-Tab"><action name="NextWindow"/></keybind>
    <keybind key="A-S-Tab"><action name="PreviousWindow"/></keybind>
    <keybind key="C-A-q"><action name="Execute"><command>killall ungoogled-chromium</command></action></keybind>
    <keybind key="C-A-s"><action name="Execute"><command>xterm -fa 'Monospace' -fs 14 -e setup-vault</command></action></keybind>
    <keybind key="C-A-u"><action name="Execute"><command>xterm -fa 'Monospace' -fs 14 -e unlock-vault</command></action></keybind>
    <keybind key="C-A-m"><action name="ShowMenu"><menu>root-menu</menu></action></keybind>
    <!--SAFEKEEP_DEV_KEYBINDS-->
  </keyboard>
  <mouse>
    <context name="Root">
      <mousebind button="Right" action="Press">
        <action name="ShowMenu"><menu>root-menu</menu></action>
      </mousebind>
    </context>
  </mouse>
  <applications>
    <application class="Chromium-browser">
      <maximized>yes</maximized>
      <decor>no</decor>
    </application>
  </applications>
</openbox_config>
EOF

echo "Configuring Openbox Menu..."
# Heredoc is quoted so the literal string `$(get-safekeep-scale)`
# survives into menu.xml unchanged — without quoting, bash would
# execute it at BUILD time inside the chroot (where there is no
# X session, so xrandr fails and the helper falls back to "1"),
# baking the wrong value into the image. Verified no other $...
# refs in the body that would have relied on build-time expansion.
cat > /etc/xdg/openbox/menu.xml << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<openbox_menu xmlns="http://openbox.org/3.4/menu">
<menu id="root-menu" label="SafeKeep OS">
  <item label="SafeKeep Tools (Browser)"><action name="Execute"><command>bash -c 'ungoogled-chromium --kiosk --start-fullscreen --app="file:///opt/safekeep/boot.html" --disable-dev-tools --incognito --force-device-scale-factor=$(get-safekeep-scale) --no-sandbox --no-first-run --allow-file-access-from-files --disable-web-security --disable-gpu --password-store=basic --disable-notifications --noerrdialogs --disable-infobars --disable-session-crashed-bubble --use-fake-ui-for-media-stream --disable-features=XdgDesktopPortalFilePicker,NativeNotifications'</command></action></item>
  <separator />
  <item label="Unlock Vault (Ctrl+Alt+U)"><action name="Execute"><command>xterm -fa 'Monospace' -fs 14 -e unlock-vault</command></action></item>
  <item label="Setup Vault - First Time (Ctrl+Alt+S)"><action name="Execute"><command>xterm -fa 'Monospace' -fs 14 -e setup-vault</command></action></item>
  <!--SAFEKEEP_DEV_MENU-->
  <separator />
  <item label="Power Off"><action name="Execute"><command>xterm -fa 'Monospace' -fs 14 -e bash -c 'echo "Shutting down SafeKeep OS..."; sync; poweroff'</command></action></item>
</menu>
</openbox_menu>
EOF

# Terminal and File Explorer: developer builds only.
# The whole session runs as root, so a terminal (or PCManFM, whose "Open in
# Terminal" and "Open With…" run any command) is a root shell — from there the
# network hardening could be undone by hand. A working SafeKeep needs neither:
# the app's Transfer Hub lists the transfer drive. Release builds leave both
# out; for troubleshooting, build with:  sudo SAFEKEEP_DEV_SHELL=1 bash build.sh
if [ "${SAFEKEEP_DEV_SHELL:-0}" = "1" ]; then
    echo "  DEVELOPER BUILD: adding Terminal (Ctrl+Alt+T) and File Explorer (Ctrl+Alt+F)."
    sed -i "s#^    <!--SAFEKEEP_DEV_KEYBINDS-->\$#    <keybind key=\"C-A-t\"><action name=\"Execute\"><command>xterm -fa 'Monospace' -fs 28</command></action></keybind>\n    <keybind key=\"C-A-f\"><action name=\"Execute\"><command>pcmanfm /media/transfer</command></action></keybind>#" /etc/xdg/openbox/rc.xml
    sed -i "s#^  <!--SAFEKEEP_DEV_MENU-->\$#  <separator />\n  <item label=\"Terminal (Ctrl+Alt+T)\"><action name=\"Execute\"><command>xterm -fa 'Monospace' -fs 28</command></action></item>\n  <item label=\"File Explorer (Ctrl+Alt+F)\"><action name=\"Execute\"><command>pcmanfm /media/transfer</command></action></item>#" /etc/xdg/openbox/menu.xml
    echo "SafeKeep developer build: Terminal and File Explorer enabled. Not for release." > /etc/safekeep-dev-shell
else
    sed -i '/<!--SAFEKEEP_DEV_KEYBINDS-->/d' /etc/xdg/openbox/rc.xml
    sed -i '/<!--SAFEKEEP_DEV_MENU-->/d' /etc/xdg/openbox/menu.xml
    rm -f /etc/safekeep-dev-shell
    # Belt and braces: no shell or file-manager launcher may remain.
    if grep -qE 'pcmanfm|xterm -fa .Monospace. -fs 28' /etc/xdg/openbox/rc.xml /etc/xdg/openbox/menu.xml; then
        echo "ERROR: a Terminal or File Explorer entry is still in the Openbox config." >&2
        exit 1
    fi
fi

# 7. Configure tint2 taskbar
echo "Configuring tint2 taskbar..."
mkdir -p /etc/xdg/tint2

cat > /etc/xdg/tint2/tint2rc << 'TINT2EOF'
# Panel
panel_items = LTSC
panel_position = bottom center horizontal
panel_size = 100% 40
panel_margin = 0 0
panel_padding = 4 2 4
panel_background_id = 1
panel_monitor = all
panel_layer = top

# Background: dark semi-transparent
rounded = 0
border_width = 0
background_color = #1a1a2e 90

# Background for active task button
rounded = 3
border_width = 1
border_color = #4488ff 60
background_color = #2a2a4e 80

# Background for inactive task button
rounded = 3
border_width = 0
background_color = #333355 50

# Taskbar
taskbar_mode = single_desktop
taskbar_padding = 2 2 4
taskbar_background_id = 0
taskbar_active_background_id = 0

# Task buttons
task_text = 1
task_icon = 1
task_centered = 0
task_maximum_size = 250 35
task_padding = 6 3 6
task_font = Sans 11
task_font_color = #e0e0e0 100
task_active_font_color = #ffffff 100
task_background_id = 3
task_active_background_id = 2

# Launcher
launcher_padding = 4 4 4
launcher_background_id = 0
launcher_icon_theme = Adwaita
launcher_icon_size = 28
launcher_tooltip = 1

# Launcher items
launcher_item_app = /usr/share/applications/safekeep-menu.desktop
launcher_item_app = /usr/share/applications/safekeep-browser.desktop
launcher_item_app = /usr/share/applications/safekeep-files.desktop

# System tray
systray_padding = 4 2 4
systray_icon_size = 22

# Clock
time1_format = %H:%M
time1_font = Sans Bold 11
clock_font_color = #e0e0e0 100
clock_padding = 8 2
clock_background_id = 0
TINT2EOF

# Create a .desktop file for the SafeKeep launcher button
mkdir -p /usr/share/applications

cat > /usr/share/applications/safekeep-menu.desktop << 'DESKEOF'
[Desktop Entry]
Name=SafeKeep Menu
Comment=Open SafeKeep application menu
Exec=xdotool key ctrl+alt+m
Icon=applications-system
Type=Application
Categories=System;
DESKEOF

# Create .desktop files for all SafeKeep apps (for the taskbar).
# Heredoc is quoted so `$(get-safekeep-scale)` survives literally into
# the .desktop file (no build-time evaluation inside the chroot). The
# Exec line is wrapped in `sh -c '...'` because .desktop launchers
# parse Exec without running it through a shell — they'd otherwise
# treat `$(...)` as a literal argument, not a substitution.
cat > /usr/share/applications/safekeep-browser.desktop << 'DESKEOF'
[Desktop Entry]
Name=SafeKeep Tools
Comment=Open SafeKeep Bitcoin Tools
Exec=sh -c 'ungoogled-chromium --app="file:///opt/safekeep/boot.html" --disable-dev-tools --incognito --force-device-scale-factor=$(get-safekeep-scale) --no-sandbox --no-first-run --allow-file-access-from-files --disable-web-security --disable-gpu --password-store=basic --disable-notifications --use-fake-ui-for-media-stream --disable-features=XdgDesktopPortalFilePicker,NativeNotifications'
Icon=chromium
Type=Application
Categories=Network;
DESKEOF

# 8. Configure clipboard and xterm for easy copy/paste
echo "Configuring clipboard sync and xterm..."

# .Xresources: make xterm use CLIPBOARD (same as Chromium) and add
# Ctrl+Shift+C/V shortcuts so copy/paste works the same everywhere
cat > /root/.Xresources << 'XREOF'
! --- xterm clipboard & usability ---
! Select-to-copy goes to CLIPBOARD (not just PRIMARY)
XTerm*selectToClipboard: true

! Ctrl+Shift+C = copy selection to clipboard
! Ctrl+Shift+V = paste from clipboard
XTerm*translations: #override \
    Ctrl Shift <Key>C: copy-selection(CLIPBOARD) \n\
    Ctrl Shift <Key>V: insert-selection(CLIPBOARD) \n\
    Ctrl <Key>minus: smaller-vt-font() \n\
    Ctrl <Key>plus: larger-vt-font() \n\
    Ctrl <Key>0: set-vt-font(d)

! Scrollback buffer
XTerm*saveLines: 10000
XTerm*scrollBar: false

! Better default colors
XTerm*background: #1a1a2e
XTerm*foreground: #e0e0e0
XTerm*cursorColor: #4488ff
XREOF

# Create a script that loads .Xresources and starts clipboard sync
cat > /usr/local/bin/start-clipboard-sync << 'CLIPEOF'
#!/bin/bash
# Load xterm settings
xrdb -merge /root/.Xresources 2>/dev/null

# autocutsel keeps PRIMARY and CLIPBOARD in sync bidirectionally
# This means: highlight text anywhere → it's on the clipboard
#             Ctrl+C in Chromium → available to middle-click paste in xterm
autocutsel -fork -selection CLIPBOARD 2>/dev/null
autocutsel -fork -selection PRIMARY 2>/dev/null
CLIPEOF
chmod +x /usr/local/bin/start-clipboard-sync

# ==================================================================
#  Multi-monitor mirroring helper
#
#  SafeKeep's kiosk runs a bare X11 session with no display manager.
#  When a second monitor is attached (e.g. an Intel NUC with HDMI +
#  DisplayPort), Xorg defaults to an extended desktop: the cursor
#  spawns on one physical screen and the zenity unlock dialog opens
#  on the other. There is no panel, no taskbar, and no visible cue
#  that the missing dialog exists — the user appears to be locked
#  out before they ever see the unlock prompt.
#
#  Forcing `--same-as` mirroring across every connected output keeps
#  the unlock UI co-located with the cursor on every screen, which
#  matches the kiosk's "single-purpose appliance" intent.
#
#  This helper is written into the image at build time and invoked
#  from /etc/xdg/openbox/autostart BEFORE safekeep-boot launches.
#  Failure modes are explicitly non-fatal so an unusual driver or
#  EDID mismatch can never block the boot sequence.
# ==================================================================
echo "Installing multi-monitor mirroring helper..."
cat > /usr/local/bin/safekeep-mirror-displays << 'MIRROREOF'
#!/bin/sh
# safekeep-mirror-displays — force every connected X output to clone the primary.
#
# Why: SafeKeep boots into a no-WM Openbox session with no panel. On
# a multi-monitor host, X defaults to an extended desktop and the
# zenity unlock dialog can land on a screen the cursor cannot reach
# (the user has no visible cursor to drag across the invisible seam
# between displays, and there is no taskbar to alt-tab to). Mirroring
# guarantees the unlock UI is reachable regardless of which physical
# port the firmware enumerated first.
#
# Behaviour contract — all of these are "exit 0, do nothing":
#   * xrandr binary not on PATH (e.g. a future Wayland kiosk build)
#   * DISPLAY unset (we are not actually inside an X session)
#   * xrandr returns no connected outputs (headless / no monitors)
#   * exactly one connected output (mirroring is a no-op)
#
# Per-output `xrandr --same-as` failures are logged but do NOT abort
# the script — one display refusing a common mode must never prevent
# the others from being mirrored, and must never block safekeep-boot.

set -u

LOG=/tmp/safekeep-mirror-displays.log
log() {
    # date -Iseconds isn't in BusyBox; fall back to plain `date`.
    ts="$(date -Iseconds 2>/dev/null || date 2>/dev/null || echo '')"
    printf '[%s] %s\n' "$ts" "$*" >> "$LOG" 2>/dev/null || true
}

# 1. Need the xrandr binary. Provided by x11-xserver-utils, which is
#    already installed alongside xset by chroot-setup.sh.
if ! command -v xrandr >/dev/null 2>&1; then
    log "xrandr not on PATH — display mirroring skipped."
    exit 0
fi

# 2. Need an X session to talk to. Openbox autostart runs under the
#    user's X session so DISPLAY is normally :0, but check anyway —
#    a future systemd-launched variant might call this from outside
#    the session.
if [ -z "${DISPLAY-}" ]; then
    log "DISPLAY is unset — not inside an X session, skipping."
    exit 0
fi

# 3. Enumerate connected outputs.
#    xrandr --query lines look like:
#       HDMI-1 connected primary 1920x1080+0+0 (normal …) 510mm x 290mm
#       DP-1 disconnected (normal left inverted right x axis y axis)
#    We want only "connected" (the leading space in the awk pattern
#    excludes "disconnected", which contains "connected" as a
#    substring and would otherwise match).
outputs="$(xrandr --query 2>/dev/null | awk '/ connected / {print $1}')"

if [ -z "$outputs" ]; then
    log "xrandr reports no connected outputs — leaving display config alone."
    exit 0
fi

# 4. Find the primary. xrandr only flags a "primary" output when one
#    has been explicitly assigned; on a fresh boot with no profile,
#    no output may carry that flag. Fall back to the first connected
#    output and promote it so --same-as has something to anchor to.
primary="$(xrandr --query 2>/dev/null | awk '/ connected primary / {print $1; exit}')"
if [ -z "$primary" ]; then
    primary="$(printf '%s\n' "$outputs" | head -n 1)"
    log "No output flagged primary — promoting $primary."
    if ! xrandr --output "$primary" --primary 2>>"$LOG"; then
        log "WARN: failed to promote $primary to primary (continuing)."
    fi
fi

# 5. Count connected outputs. Single-monitor setups are the common
#    case and require no further work.
n="$(printf '%s\n' "$outputs" | grep -c .)"
log "Detected $n connected output(s); primary=$primary."

if [ "$n" -le 1 ]; then
    log "Single-monitor setup — no mirroring required."
    exit 0
fi

# 6. Mirror every non-primary connected output onto the primary.
#    --auto picks each output's preferred mode; --same-as anchors its
#    framebuffer origin at the primary's (0,0) so the cursor and any
#    UI window appear on every physical screen simultaneously.
fails=0
for out in $outputs; do
    [ "$out" = "$primary" ] && continue
    if xrandr --output "$out" --auto --same-as "$primary" 2>>"$LOG"; then
        log "Mirrored $out -> $primary."
    else
        fails=$((fails + 1))
        log "WARN: failed to mirror $out -> $primary (continuing)."
    fi
done

log "Display mirror setup complete (failures: $fails)."
exit 0
MIRROREOF
chmod +x /usr/local/bin/safekeep-mirror-displays

# Create .desktop file for file manager launcher in tint2 (developer builds
# only — see the Terminal / File Explorer note in the Openbox section).
if [ "${SAFEKEEP_DEV_SHELL:-0}" = "1" ]; then
cat > /usr/share/applications/safekeep-files.desktop << 'DESKEOF'
[Desktop Entry]
Name=File Explorer
Comment=Browse files
Exec=pcmanfm /media/transfer
Icon=system-file-manager
Type=Application
Categories=System;
DESKEOF
else
    rm -f /usr/share/applications/safekeep-files.desktop
fi

# 9. Hide internal partitions from the file manager
# The udev rules in config/99-hide-drives.rules are copied into the image
# by build.sh (Phase 3). They hide all internal partitions (EFI, OS, data,
# LUKS, device-mapper) so only the TRANSFER airlock is visible in PCManFM.
echo "Configuring partition visibility..."

# Configure PCManFM to open at the Transfer partition by default
mkdir -p /etc/xdg/pcmanfm/default
cat > /etc/xdg/pcmanfm/default/pcmanfm.conf << 'PCMEOF'
[config]
bm_open_method=0

[volume]
mount_on_startup=0
mount_removable=0
autorun=0

[ui]
always_show_tabs=0
hide_close_btn=0
side_pane_mode=places
PCMEOF

# 10. Configure Autostart
echo "Configuring Autostart..."
# Heredoc is quoted so `$(get-safekeep-scale)` near the bottom of the
# block survives literally into the autostart file — without quoting,
# bash would substitute it at BUILD time inside the chroot (no X
# session, helper returns "1") and bake that fixed value in. With the
# quote, the `#!/bin/sh` shebang gets to evaluate the substitution at
# autostart time on the actual target hardware. Verified no other
# build-time $... references inside this block.
cat > /etc/xdg/openbox/autostart << 'EOF'
#!/bin/sh

xset s off
xset s noblank
xset -dpms

# Force GTK to use raw local files
export GTK_USE_PORTAL=0
export NO_AT_BRIDGE=1
export GIO_USE_VFS=local
export GIO_USE_VOLUME_MONITOR=unix

# Sync clipboard between apps (PRIMARY ↔ CLIPBOARD)
/usr/local/bin/start-clipboard-sync &

# Force every connected display to mirror the primary BEFORE the unlock
# UI is launched. Without this, multi-monitor hosts (Intel NUC w/ two
# screens, Mac with external display, etc.) leave the cursor on one
# screen and the zenity unlock dialog on another — effectively locking
# the user out of their own boot. The helper exits silently on
# single-monitor setups and on hardware where xrandr cannot find a
# common mode, so it can never block the boot sequence.
# Run synchronously: safekeep-boot's first action is to draw a zenity
# dialog, which must already see the mirrored layout.
/usr/local/bin/safekeep-mirror-displays || true

# NOTE: tint2 is intentionally NOT launched here.
# SafeKeep runs in true kiosk mode (--kiosk) with no OS panel, clock,
# or taskbar visible. The tint2 package is kept installed for emergency
# recovery (user can launch it manually from an Openbox menu if needed).

# Boot wrapper: vault setup/unlock → then Chromium (kiosk mode)
# Output is captured to a log file for post-mortem debugging.
# Without this, any failure in safekeep-boot is completely invisible
# because the process runs in the background with no controlling terminal.
SAFEKEEP_SCALE_FACTOR=$(get-safekeep-scale) safekeep-boot >> /tmp/safekeep-boot.log 2>&1 &
EOF
chmod +x /etc/xdg/openbox/autostart

echo "Setting up automatic login..."
mkdir -p /etc/systemd/system/getty@tty1.service.d/
cat > /etc/systemd/system/getty@tty1.service.d/override.conf << 'EOF'
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin root --noclear %I $TERM
EOF

cat > /root/.profile << 'EOF'
if [ -z "$DISPLAY" ] && [ "$XDG_VTNR" = 1 ]; then
  exec startx
fi
EOF

echo "exec dbus-launch --exit-with-session openbox-session" > /root/.xinitrc

cat > /etc/X11/Xwrapper.config << 'EOF'
allowed_users=console
EOF

echo "Configuring trackpad gestures..."
mkdir -p /etc/X11/xorg.conf.d
cat > /etc/X11/xorg.conf.d/40-mac-trackpad.conf << 'EOF'
Section "InputClass"
    Identifier "libinput touchpad catchall"
    MatchIsTouchpad "on"
    Driver "libinput"
    Option "Tapping" "on"
    Option "ClickMethod" "clickfinger"
EndSection
EOF

# ==================================================================
#  BOOT SPLASH — Silent GRUB + ASCII Art Early-Boot Service
#  Replaces scrolling kernel logs with a clean SafeKeep Vault
#  loading screen until the Openbox/Chromium UI takes over.
# ==================================================================

# --- Step 1: Silence the Bootloader (GRUB) ---
echo "Configuring silent GRUB boot..."

if [ -f /etc/default/grub ]; then
    # File exists — patch in place.
    # "noswap" is appended to forbid the kernel from ever activating any
    # swap device it finds on the host machine. Combined with `swapoff -a`
    # at safekeep-boot.sh entry, this mechanically prevents browser memory
    # (and therefore the master seed) from ever being paged to a physical
    # disk. Part of the "Absolute Amnesia" guarantee.
    sed -i 's/^GRUB_CMDLINE_LINUX_DEFAULT=.*/GRUB_CMDLINE_LINUX_DEFAULT="quiet splash loglevel=0 systemd.show_status=false rd.systemd.show_status=false vt.global_cursor_default=0 console=tty3 fbcon=nodefer udev.log_priority=3 logo.nologo bgrt_disable noswap"/' /etc/default/grub

    if grep -q '^GRUB_TIMEOUT=' /etc/default/grub; then
        sed -i 's/^GRUB_TIMEOUT=.*/GRUB_TIMEOUT=0/' /etc/default/grub
    else
        echo 'GRUB_TIMEOUT=0' >> /etc/default/grub
    fi

    if grep -q '^GRUB_TIMEOUT_STYLE=' /etc/default/grub; then
        sed -i 's/^GRUB_TIMEOUT_STYLE=.*/GRUB_TIMEOUT_STYLE=hidden/' /etc/default/grub
    else
        echo 'GRUB_TIMEOUT_STYLE=hidden' >> /etc/default/grub
    fi
else
    # File doesn't exist yet — create it from scratch
    mkdir -p /etc/default
    cat > /etc/default/grub << 'GRUBEOF'
GRUB_DEFAULT=0
# "noswap" is part of the Absolute Amnesia guarantee — the kernel is
# barred from activating any swap device found on the host machine, so
# browser memory holding the master seed can never be paged to a
# physical disk.
GRUB_CMDLINE_LINUX_DEFAULT="quiet splash loglevel=0 systemd.show_status=false rd.systemd.show_status=false vt.global_cursor_default=0 console=tty3 fbcon=nodefer udev.log_priority=3 logo.nologo bgrt_disable noswap"
GRUB_CMDLINE_LINUX=""
GRUB_TIMEOUT=0
GRUB_TIMEOUT_STYLE=hidden
GRUBEOF
    echo "Created /etc/default/grub from scratch."
fi

# update-grub may not exist yet in minimal chroot — defer if absent
if command -v update-grub > /dev/null 2>&1; then
    update-grub
else
    echo "NOTICE: update-grub not found — GRUB config written but regeneration deferred to bootloader install phase."
fi

# ==================================================================
#  ABSOLUTE AMNESIA — Swap Disablement & tmpfs Hardening
# ------------------------------------------------------------------
#  The live USB must NEVER write browser memory (including the master
#  seed) to a physical disk. "Absolute Amnesia" is a stack of controls:
#
#    1. GRUB  → `noswap` kernel parameter (see Step 1 above)
#    2. sysctl → `vm.swappiness=0` (belt-and-braces)
#    3. fstab → tmpfs for /tmp + /var/tmp with noexec,nosuid,nodev
#    4. boot  → `swapoff -a` at safekeep-boot.sh entry (runtime defense)
#    5. UI    → `RAM-only mode verified` attestation in the welcome screen
#
#  Any one of these is sufficient defense in isolation; together they
#  make a paged seed mechanically impossible under any configuration
#  the user's host machine presents.
# ==================================================================
echo "Configuring Absolute Amnesia (sysctl swappiness + tmpfs fstab)..."

# --- vm.swappiness=0 via sysctl drop-in ---
mkdir -p /etc/sysctl.d
cat > /etc/sysctl.d/99-safekeep-amnesia.conf << 'SYSCTLEOF'
# SafeKeep OS — Absolute Amnesia
# Swappiness is the kernel's willingness to move anonymous pages
# (i.e. browser heap) out to a swap device. We set it to 0 as a
# second line of defense behind the `noswap` kernel parameter,
# so the kernel will not page even if a swap device is somehow
# active. The OOM killer is preferred over a single paged-out byte.
vm.swappiness = 0
SYSCTLEOF

# --- tmpfs mounts for /tmp and /var/tmp ---
# These directories are intentionally RAM-only with hardened flags.
# `noexec` blocks running binaries from them (common malware path),
# `nosuid` blocks setuid escalation, `nodev` blocks device-file
# creation. Hard size caps prevent runaway allocations from wedging
# the system. /tmp also holds /tmp/safekeep-boot.log; the 256M cap
# is plenty for session-lifetime logging.
mkdir -p /etc
touch /etc/fstab
# Strip any previous SafeKeep tmpfs lines so re-running the setup
# script is idempotent.
sed -i '/# SAFEKEEP-AMNESIA-TMPFS/d' /etc/fstab
cat >> /etc/fstab << 'FSTABEOF'
# SAFEKEEP-AMNESIA-TMPFS — Absolute Amnesia guarantee (do not remove)
tmpfs  /tmp      tmpfs  defaults,noexec,nosuid,nodev,size=256M,mode=1777  0  0
tmpfs  /var/tmp  tmpfs  defaults,noexec,nosuid,nodev,size=64M,mode=1777   0  0
FSTABEOF

# Mask the systemd-provided tmp.mount unit if it exists — our fstab
# entry is authoritative and must not race with the packaged unit.
if [ -e /usr/share/systemd/tmp.mount ] || [ -e /lib/systemd/system/tmp.mount ]; then
    systemctl mask tmp.mount 2>/dev/null || true
fi

echo "Absolute Amnesia configured: noswap + swappiness=0 + tmpfs fstab."

# ==================================================================
#  SNAP SHUTDOWN — Aggressive systemd Stop Timeouts
# ------------------------------------------------------------------
#  Problem: when the user triggers poweroff from the SafeKeep UI,
#  systemd walks the unit graph sending SIGTERM and WAITS for
#  DefaultTimeoutStopSec (90s upstream, 15s on Ubuntu with a
#  user-facing override) before escalating to SIGKILL. Stubborn
#  clients — a Chromium kiosk chewing on an incognito teardown,
#  a zombie Xorg still holding tty7, an autocutsel child that
#  missed SIGTERM — stall the whole shutdown sequence for roughly
#  10 seconds of user-visible hang before the hardware actually
#  cuts power.
#
#  Why we can afford aggressive timeouts: SafeKeep OS runs entirely
#  from RAM. There is no persistent filesystem to flush, no
#  database to quiesce, no journaled state that depends on a
#  well-behaved teardown. The seed/passphrase amnesia guarantee is
#  provided by the kernel's power-off path (memory is electrically
#  lost) combined with the noswap + vm.swappiness=0 + tmpfs-only
#  stack above — *not* by any userspace cleanup hook. A service
#  that ignores SIGTERM for 1 second gains nothing by being granted
#  a 14-second extension; it just makes the user wait.
#
#  Fix: set DefaultTimeoutStopSec=1s system-wide. Combined with the
#  per-unit TimeoutStopSec=1s baked into safekeep-session.service,
#  this caps the maximum SIGTERM→SIGKILL window for every unit in
#  the shutdown graph at one second.
#
#  DefaultTimeoutAbortSec tracks DefaultTimeoutStopSec when the unit
#  enters watchdog-abort state; we mirror it so a crashing service
#  doesn't re-open the 10s hole via a different code path.
# ==================================================================
echo "Configuring snap shutdown (DefaultTimeoutStopSec=1s)..."

# /etc/systemd/system.conf ships with most [Manager] keys commented
# out as documentation. Our sed handles both forms: "#DefaultTimeoutStopSec="
# (stock, commented) and "DefaultTimeoutStopSec=90s" (already uncommented
# by a previous edit or a different base image). If the key is missing
# entirely — unusual but possible on stripped minimal images — we append it.
if [ -f /etc/systemd/system.conf ]; then
    # Handle DefaultTimeoutStopSec (the user-visible SIGTERM→SIGKILL window)
    if grep -qE '^[#[:space:]]*DefaultTimeoutStopSec=' /etc/systemd/system.conf; then
        sed -i -E 's|^[#[:space:]]*DefaultTimeoutStopSec=.*|DefaultTimeoutStopSec=1s|' /etc/systemd/system.conf
    else
        # [Manager] section must exist for the key to be honored — system.conf
        # always ships with it, but guard anyway.
        if ! grep -q '^\[Manager\]' /etc/systemd/system.conf; then
            echo '[Manager]' >> /etc/systemd/system.conf
        fi
        echo 'DefaultTimeoutStopSec=1s' >> /etc/systemd/system.conf
    fi

    # Handle DefaultTimeoutAbortSec (watchdog-triggered abort window —
    # separate knob, defaults to tracking StopSec but we set it explicitly
    # to close any ambiguity on images where it has been separately tuned).
    if grep -qE '^[#[:space:]]*DefaultTimeoutAbortSec=' /etc/systemd/system.conf; then
        sed -i -E 's|^[#[:space:]]*DefaultTimeoutAbortSec=.*|DefaultTimeoutAbortSec=1s|' /etc/systemd/system.conf
    else
        echo 'DefaultTimeoutAbortSec=1s' >> /etc/systemd/system.conf
    fi

    echo "  Patched /etc/systemd/system.conf: DefaultTimeoutStopSec=1s, DefaultTimeoutAbortSec=1s"
else
    # system.conf missing entirely (extreme minimal chroot) — synthesise it.
    # systemd reads an absent file as "all defaults", so creating a minimal
    # file with just our overrides is sufficient.
    mkdir -p /etc/systemd
    cat > /etc/systemd/system.conf << 'SYSCONFEOF'
# SafeKeep OS — minimal system.conf, only tuned for snap shutdowns.
# RAM-only OS, no persistent state, no reason to wait 90s for a SIGTERM.
[Manager]
DefaultTimeoutStopSec=1s
DefaultTimeoutAbortSec=1s
SYSCONFEOF
    echo "  Created /etc/systemd/system.conf from scratch with DefaultTimeoutStopSec=1s"
fi

# Also drop a conf.d snippet — belt-and-braces. Some systemd builds prefer
# drop-ins (which don't require rewriting the packaged system.conf on
# upgrade) and the existing 10-safekeep-nocore.conf already uses this
# pattern. Keys in system.conf.d/*.conf override the base system.conf.
mkdir -p /etc/systemd/system.conf.d
cat > /etc/systemd/system.conf.d/20-safekeep-snap-shutdown.conf << 'SNAPEOF'
# SafeKeep OS — Snap Shutdown.
# RAM-only live USB; there is nothing for userspace to flush on power-off.
# Cap SIGTERM→SIGKILL at 1s to eliminate the ~10s shutdown hang caused by
# stubborn Chromium / Xorg teardown paths holding up systemd's stop graph.
[Manager]
DefaultTimeoutStopSec=1s
DefaultTimeoutAbortSec=1s
SNAPEOF
echo "  Created /etc/systemd/system.conf.d/20-safekeep-snap-shutdown.conf"

echo "Snap shutdown configured: DefaultTimeoutStopSec=1s (system-wide)."

# ==================================================================
#  NO EJECT AT SHUTDOWN — mask casper.service
# ------------------------------------------------------------------
#  casper.service runs /sbin/casper-stop at the very end of every
#  shutdown. It "caches" a fixed list of files (halt, reboot, systemd,
#  plymouth...) and then runs `eject` on the boot device. `noprompt`
#  on the kernel line only skips the "remove the installation medium"
#  prompt — the eject still happens. On a USB stick the kernel then
#  sees a zero-size disk, so any page of the running system that is
#  not already in RAM fails to load ("sd [sda] access beyond end of
#  device" / "SQUASHFS error: Failed to read block", scrolling until
#  the power button is held). It shows up after an in-place update:
#  writing and reading back ~1.3 GB pushes the running system's pages
#  out of memory, then Restart now needs them after the eject.
#
#  Nothing here needs casper-stop: the stick is never ejected by hand,
#  there are no persistence snapshots to resync (nopersistent), and
#  systemd's own shutdown remounts the OS partition read-only.
systemctl mask casper.service 2>/dev/null || ln -sf /dev/null /etc/systemd/system/casper.service
echo "casper.service masked: no eject of the USB stick at shutdown."

# ==================================================================
#  KEEP THE KERNEL'S CONSOLE FONT AND PALETTE — mask console-setup
#  and setvtrgb
# ------------------------------------------------------------------
#  The boot logo (/etc/safekeep-splash.txt) is on tty1 before these
#  run. console-setup.service then loads its own font and resets every
#  console's charset, and the logo's block and box characters already
#  on screen turn into "?". setvtrgb.service loads Ubuntu's palette,
#  whose colour 3 is yellow, over the logo's Bitcoin orange.
#
#  SafeKeep needs neither: the text consoles only show the logo screens
#  (every getty is masked, the session runs in X on vt7, and X sets its
#  own keyboard layout; the console keymap is keyboard-setup.service).
#  The kernel's built-in font draws all the logo's characters.
systemctl mask console-setup.service setvtrgb.service 2>/dev/null || {
    ln -sf /dev/null /etc/systemd/system/console-setup.service
    ln -sf /dev/null /etc/systemd/system/setvtrgb.service
}
echo "console-setup.service and setvtrgb.service masked: kernel font and palette kept."

# console-setup also ships a udev rule that runs cached_setup_font.sh
# (setfont + a charset reset on every tty) whenever a console appears.
# That happens when the graphics driver takes the screen over during
# boot — after the logo is drawn — and turned its block and box
# characters into "?". A same-named rule in /etc/udev/rules.d pointing
# at /dev/null overrides the packaged one.
mkdir -p /etc/udev/rules.d
ln -sf /dev/null /etc/udev/rules.d/90-console-setup.rules
echo "90-console-setup.rules masked: no console font reload during boot."

# --- Step 2: Create the Splash Art File ---
# Same two-tone logo as skb_logo in safekeep-boot.sh (keep the two in
# step). The file holds raw escape codes: OSC P redefines palette colour
# 3 as Bitcoin orange (#F7931A) on the Linux console, █ blocks are drawn
# in colour 3 and the box-drawing "shadow" in dark grey. safekeep-splash
# .service simply `cat`s it to tty1. Every row is ≤80 columns, and every
# character used is in CP437, so the kernel's own VGA font draws it.
echo "Creating boot splash art..."
{
    printf '\033]P3F7931A'
    printf '\n\n'
    while IFS= read -r _skb_line; do
        _skb_line=${_skb_line//█/$'\033[22;33m'█$'\033[90m'}
        printf '\033[90m%s\033[0m\n' "$_skb_line"
    done << 'SPLASHLOGO'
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
SPLASHLOGO
    printf '\n'
    printf '\033[90m%b\033[0m\n' \
        "                     ╔═══════════════════════════════════╗" \
        "                     ║             \033[22;37mloading...\033[90m            ║" \
        "                     ╚═══════════════════════════════════╝"
    printf '\n'
    printf '\033[22;37m%s\033[0m\n' "                            Air-gapped. Open source."
    printf '                \033[90m────────────\033[22;37m  don'"'"'t trust, verify.  \033[90m────────────\033[0m\n'
    printf '\n'
} > /etc/safekeep-splash.txt

# --- Step 3: Create the Early-Boot Systemd Service ---
echo "Creating safekeep-splash systemd service..."
cat > /etc/systemd/system/safekeep-splash.service << 'SVCEOF'
[Unit]
Description=SafeKeep Vault Boot Splash
DefaultDependencies=no
After=local-fs.target
Before=sysinit.target

[Service]
Type=oneshot
StandardOutput=tty
TTYPath=/dev/tty1
ExecStartPre=/usr/bin/clear
ExecStart=/bin/cat /etc/safekeep-splash.txt

[Install]
WantedBy=sysinit.target
SVCEOF

systemctl enable safekeep-splash.service

# --- Step 3.1: Redraw the splash once the graphics driver owns the screen ---
# The splash above is drawn very early. When the laptop's graphics driver
# (i915, amdgpu, ...) loads, the kernel hands the console over to it and
# re-renders what is already on screen; the logo's block and box characters
# don't survive that (they turn into "?"), while anything written afterwards
# is fine. A udev rule starts this unit when a graphics card appears; it
# waits a second for the console takeover, then clears tty1 and draws the
# splash again. Nothing waits for it. (It used to wait for
# systemd-udev-settle, which held up the whole start by about 2 seconds.)
cat > /etc/systemd/system/safekeep-splash-redraw.service << 'SVCEOF'
[Unit]
Description=SafeKeep Vault Boot Splash (redraw after the graphics driver takes over)
DefaultDependencies=no
After=safekeep-splash.service

[Service]
Type=oneshot
StandardOutput=tty
TTYPath=/dev/tty1
ExecStartPre=/bin/sleep 1
ExecStartPre=/usr/bin/clear
ExecStart=/bin/cat /etc/safekeep-splash.txt
SVCEOF
cat > /etc/udev/rules.d/71-safekeep-splash-redraw.rules << 'UDEVEOF'
# Redraw the boot splash when a graphics card appears (safekeep-splash-redraw.service).
ACTION=="add", SUBSYSTEM=="drm", KERNEL=="card[0-9]*", TAG+="systemd", ENV{SYSTEMD_WANTS}+="safekeep-splash-redraw.service"
UDEVEOF
systemctl disable safekeep-splash-redraw.service 2>/dev/null || true

# --- Step 3.5: Enable the kiosk session unit ---
# safekeep-session.service is the permanent replacement for the old
# getty@tty1-autologin → .profile → startx chain (severed by the hardening
# sweep in safekeep-harden.sh which masks every getty instance). The unit
# file itself is installed by build.sh *before* this script runs, so enabling
# it here is just a matter of creating the graphical.target.wants/ symlink.
#
# Setting default target to graphical.target is redundant on the Ubuntu base
# image we debootstrap from (already default), but we do it here to make the
# contract explicit: if someone later switches the base image to minimal,
# the kiosk still comes up automatically.
systemctl enable safekeep-session.service
systemctl set-default graphical.target

# --- Step 4: Prevent getty from clearing tty1 ---
# By default, systemd's getty wipes the terminal before presenting a login
# prompt (or handing off to startx). This destroys our splash art.
# TTYVTDisallocate=no keeps the framebuffer contents intact.
mkdir -p /etc/systemd/system/getty@tty1.service.d/
cat > /etc/systemd/system/getty@tty1.service.d/noclear.conf << 'NOCLEAREOF'
[Service]
TTYVTDisallocate=no
NOCLEAREOF

echo "Boot splash configured."

# ==================================================================

echo "Creating default directories..."
mkdir -p /root/Downloads /root/Desktop /root/Documents /root/.local/share

echo "Cleaning up tmp directories..."
rm -rf /tmp/*

echo "Chroot configuration complete!"
