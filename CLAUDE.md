# Notes for Claude

## Where the app runs
- SafeKeepVault (`app/boot.html`) runs only on desktop and laptop computers, booted from the SafeKeep USB flash drive. It is never used on a phone.
- Don't design for, test at or mention phone widths for this app. Check layouts at laptop and desktop window sizes.
- The online Courier Tool (separate repo, Pasalon0404/safekeep-companion) is a web app and can be opened on phones. This note applies only to SafeKeepVault.

## Where the code goes
- `app/boot.html` is an outline: each `@@include path@@` line stands for a file in `app/src/`. Edit the file in `app/src/`, not a built copy.
- New code goes in the file for its job in `app/src/js/`, `app/src/css/` or `app/src/html/`. A new file must be listed in `app/boot.html`, where the order matters, and added to git.
- All the JavaScript shares one script (they are not modules), so names must be unique across files.
- Tests read the joined app with `readApp()` from `app/shared/assemble.mjs`. Don't point to code by line number; name the function.

## Wording
- In anything users read (the app, OS dialogs, release notes, the website), call the USB device a "USB flash drive" or "flash drive", never a "stick".
- Write American English, in spelling and vocabulary: "Mom", not "Mum"; "check a box", not "tick"; "color", "center", "gray", "recognize".

## Releases
- Merge features and small changes to `main` without bumping `app/VERSION`. Builds from `main` are for the owner's own use only.
- Bump the version, write release notes, push a tag or prepare website changes only when the owner says it's time for a release.
- With every release, include a section in the website handoff called "What is no longer true." List every behavior, limit, button name, menu path, supported device or security claim that changed or was removed, with the old and new wording. Also list any screens that look different, so their website screenshots can be retaken. Say what was tested on real hardware and what wasn't.
