# Splitting `boot.html` into source files

**Status: steps 1 and 2 are done: every area has moved. Step 3, the tidying, is next.** (Dec 27, 2026)

## In short

`app/boot.html` was 51,649 lines in one file. This plan cuts it into
smaller files (137 in the end), named by what they do, that the build joins back together.

- **The app doesn't change.** It is still one `boot.html` on the flash drive,
  with the same checksum and signature steps for a release.
- **We can prove that.** The same commit's app, built from one file or from
  the pieces, must have the same SHA-256. A trial has already done this (below).
- **It doesn't make the app smaller or safer by itself.** It makes the code
  easier to read, review and change without breaking something else.

## Why

- A person or a tool reviewing the signing code has to find it among 51,000
  lines. After the split it is one folder, `src/js/psbt/`.
- A change's file list says which area it touched. Today it always says
  `boot.html`.
- Two pieces of work in different areas stop colliding in the same file.

## The trial

Done on a scratch copy of `main` (`063d427`), not in the repo:

| Check | Result |
|---|---|
| Pieces joined back together, compared with today's `boot.html` | identical |
| `npm run build` from one file and from the pieces | same SHA-256 (`9894afe6…`) |
| `npm run build:demo-file` from one file and from the pieces | same SHA-256 (`e3aeecb0…`) |

The full test suite wasn't run on that copy. Step 1 did run it, and all tests pass.

## How it works

`app/boot.html` stays, as a short frame that lists the pieces in order:

Each include is alone on its line:

```
@@include js/psbt/ingest.js@@
@@include js/psbt/change-audit.js@@
@@include js/psbt/silent-payments.js@@
```

A small file, `app/shared/assemble.mjs`, replaces each line with that file's
text, exactly as it is. The build, the dev server and the tests all use it.
No new npm package is needed.

It stops with an error if a listed file is missing, a file is listed twice, a
file in `src/` isn't listed, or a path leads outside `src/`. A forgotten piece
must never build quietly. A file in `src/` that was never added to git marks
the build `+ local changes`, so it can't pass for a release.

**The pieces are not JavaScript modules.** They still share one script, as
now, so any function can call any other and the order of the list matters.
Real modules would mean rewriting how about 1,300 functions find each other,
with a real chance of new bugs. It would be a separate decision, one area at
a time, and this split doesn't depend on it.

## The pieces

| Folder | What's in it | Files | Lines |
|---|---|---|---|
| `src/js/psbt/` | Signing: loading a transaction, change checks, silent payments, review, signing, co-signing, export | 20 | 9,500 |
| `src/js/tools/` | Passphrases, SeedQR, QR transfer, notes and documents, backup and restore, Transfer Drive, wallet record, seed management, message signing, 2FA | 19 | 11,300 |
| `src/js/app/` | Dashboard, screens, lock, temporary sessions, clearing memory, QR scanner | 20 | 5,800 |
| `src/js/seeds/` | Making and restoring seeds, entropy, Seed XOR, SLIP-39, Seed Vault, BIP-85 | 13 | 5,300 |
| `src/js/descriptor/` | Building, checking, importing and backing up descriptors | 11 | 4,100 |
| `src/js/settings/` | Updates, master passphrase, security keys, seed storage, Coldcard, Trezor | 8 | 1,800 |
| `src/js/start/` | Keyboard safety and the preview fallback, dev mode (left out of the built app) | 2 | 1,900 |
| `src/css/` | Styles, in the order they apply | 21 | 6,600 |
| `src/html/` | One file per screen, the lock screen and the reset dialogs | 23 | 5,100 |
| `boot.html` | The outline of the page: header, status bar, and the list of pieces | 1 | 400 |

Line counts are rounded. There are more, smaller files than the 75 first
planned, because each cut is at a section heading that was already there. The
largest is 1,445 lines (wallet export files).

## Steps

**Step 1: the joining code, and one area.**
- Add `assemble.mjs`, with its own test for each error above.
- Use it in `build-offline.mjs` and `vite.config.js`.
- About 60 test files read `boot.html` directly. Point them at one shared
  helper that returns the joined text. What they check stays the same.
- Move private notes and documents only.

**Step 2: everything else, in one mechanical PR.**
I first suggested moving one area at a time. The trial changes that: a
matching SHA-256 covers the whole move at once, and a half-split file would
be the most confusing state to work in. No other edits go in this PR.

**Step 3: tidy up.**
- Fix comments that no longer fit: the dev-mode notes that suggest
  `npx serve`, and headings left beside the wrong tool.
- Update the README (it says the app is one file of about 52,000 lines) and
  `PROJECT_NOTES.md`.
- Add a line to `CLAUDE.md` saying where code goes.

## Checks for each step

1. The joined text is identical to the `boot.html` before the step.
2. The app and the demo file, built from both with the same version stamp,
   have the same SHA-256.
3. The full test suite passes, with none skipped, here and on GitHub.
4. After step 2, one flash-drive boot and unlock. The app is the same apart
   from its version stamp, so this only confirms the build steps on the Mac.

If check 1 or 2 fails, the step doesn't go in.

## What it costs

- **Previewing without a build:** a plain web server (`npx serve`) can't join
  the pieces. Use `npm run dev`.
- **History:** `git blame` on a moved file points at the move. `git blame -C -C`
  still finds the original commit.
- **Error line numbers:** the app reports lines in the built file, as now.
  They won't match a piece directly, so the function name is what to search for.
- **Open branches:** a branch started before step 2 will conflict. Step 2
  should go in when no other app work is open.
- **Undoing it:** revert the PR. Nothing on a flash drive or in a vault
  depends on it.

Your build commands on the Mac and the ZBook stay the same. Old releases can
still be rebuilt and checked, because each tag has its own build code.

## Not part of this

No rewriting, renaming or deleting of code, no change to how anything looks,
no version bump, and no release needed for it.
