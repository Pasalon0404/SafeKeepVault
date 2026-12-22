#!/usr/bin/env bash
# Run every test: app/test-*.mjs and usbbootdrive/tests/test-*.py.
#
#   cd app && npm run build && bash run-tests.sh
#
# Some tests open dist/, so build first. Prints the output of a test only when
# it fails. A test that lacks a tool skips itself or part of itself: those are
# listed, and with --no-skips (GitHub) they count as failures. JOBS sets how
# many run at once (default 3).
set -u
cd "$(dirname "$0")" || exit 1
[ -f dist/boot.html ] || { echo "dist/boot.html is missing: run 'npm run build' first."; exit 1; }
STRICT=0; [ "${1:-}" = "--no-skips" ] && STRICT=1
LOGS="$(mktemp -d)"; export LOGS
trap 'rm -rf "$LOGS"' EXIT

run_one() {
    name="$(basename "$1")"
    case "$1" in *.py) run=python3 ;; *) run=node ;; esac
    if "$run" "$1" > "$LOGS/$name.log" 2>&1; then echo "ok    $name"
    else echo "$name" >> "$LOGS/failed"; echo "FAIL  $name"; fi
}
export -f run_one

all="$(ls test-*.mjs ../usbbootdrive/tests/test-*.py)"
# These two both build the demo file into the same folder, so not at once.
builders='^test-demo-(file|mode)\.mjs$'
echo "$all" | grep -vE "$builders" | xargs -P "${JOBS:-3}" -I{} bash -c 'run_one "$1"' _ {}
for f in $(echo "$all" | grep -E "$builders"); do run_one "$f"; done

ran="$(ls "$LOGS"/*.log | wc -l | tr -d ' ')"
want="$(echo "$all" | wc -l | tr -d ' ')"
skips="$(cd "$LOGS" && grep -iE '\bskip(ped)?\b' ./*.log | grep -v '\[PASS\]' | sed 's|^\./||')"
if [ -f "$LOGS/failed" ]; then
    while read -r name; do printf '\n===== %s =====\n' "$name"; tail -n 60 "$LOGS/$name.log"; done < "$LOGS/failed"
fi
if [ -n "$skips" ]; then printf '\nSkipped (a tool is missing here):\n%s\n' "$skips"; fi
failed=0; [ -f "$LOGS/failed" ] && failed="$(wc -l < "$LOGS/failed" | tr -d ' ')"
printf '\n%s of %s test files run, %s failed.\n' "$ran" "$want" "$failed"
[ "$failed" = 0 ] && [ "$ran" = "$want" ] || exit 1
if [ "$STRICT" = 1 ] && [ -n "$skips" ]; then echo "Skips are not allowed here."; exit 1; fi
exit 0
