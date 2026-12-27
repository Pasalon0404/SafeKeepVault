/**
 * test-assemble.mjs — boot.html and the pieces in src/ (shared/assemble.mjs).
 *   1. A piece is put in exactly as it is, in the order listed.
 *   2. Every mistake stops the build: missing, listed twice, not listed,
 *      outside src/, a link out of src/, no line break at the end, an include
 *      in a piece, an include sharing its line.
 *   3. The app's own pieces: each JavaScript piece parses alone, so none was
 *      cut inside a function or comment, and none ends the script around it.
 *   4. A piece not added to git marks the build "+ local changes".
 * Run: node test-assemble.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import vm from 'node:vm';
import { assemble, readApp, APP_DIR } from './shared/assemble.mjs';

let pass = 0, fail = 0;
const ck = (n, c, x) => { c ? pass++ : fail++; if (!c || process.env.V) console.log((c ? '  PASS ' : '  FAIL ') + n + (c || x === undefined ? '' : '  -> ' + x)); };
const root = mkdtempSync(join(tmpdir(), 'skv-assemble-'));
let n = 0;
const src = (files) => { const d = join(root, String(n++), 'src'); mkdirSync(d, { recursive: true }); for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), t); } return d; };
const stops = (name, frame, dir, want) => { let msg = ''; try { assemble(frame, dir); } catch (e) { msg = e.message; } ck(name, want.test(msg), msg || 'no error'); };

try {
    const tricky = "a = '$& $1 $$ $`';\r\n\u2028é \\n\n\n";
    const two = src({ 'js/a.js': tricky, 'css/b.css': 'b{}\n' });
    ck('exactly as it is, in order', assemble('<x>\n@@include css/b.css@@\n@@include js/a.js@@\n</x>', two) === '<x>\nb{}\n' + tricky + '</x>');
    ck('as the last line, without a line break', assemble('@@include js/a.js@@\n@@include css/b.css@@', two) === tricky + 'b{}\n');
    ck('no pieces: unchanged', assemble('<x>\n\n</x>', join(root, 'none')) === '<x>\n\n</x>');
    writeFileSync(join(two, '.DS_Store'), 'x');
    ck('.DS_Store is ignored', !!assemble('@@include js/a.js@@\n@@include css/b.css@@\n', two));

    const one = src({ 'js/a.js': 'a\n' });
    stops('missing', '@@include js/a.js@@\n@@include js/gone.js@@\n', one, /src\/js\/gone\.js, which does not exist/);
    stops('listed twice', '@@include js/a.js@@\n@@include js/a.js@@\n', one, /listed twice/);
    stops('not listed', '<x>\n', one, /not listed in boot\.html: js\/a\.js/);
    stops('a stray file of another kind', '@@include js/a.js@@\n', src({ 'js/a.js': 'a\n', 'js/a copy.js': 'a\n' }), /a copy\.js/);
    for (const bad of ['../boot-entry.js', 'js/../js/a.js', '/etc/a.js', './js/a.js', 'js//a.js', 'JS/A.js', 'js/a.txt', '', 'js\\a.js']) stops(`path "${bad}"`, `@@include ${bad}@@\n`, one, /is not a file name inside src/);
    writeFileSync(join(root, 'outside.js'), 'o\n');
    const linked = src({}); symlinkSync(join(root, 'outside.js'), join(linked, 'l.js'));
    stops('a link out of src/', '@@include l.js@@\n', linked, /link to a file outside/);
    stops('no line break at the end', '@@include js/a.js@@\n', src({ 'js/a.js': 'a' }), /end with a line break/);
    stops('an include in a piece', '@@include js/a.js@@\n', src({ 'js/a.js': '@@include js/b.js@@\n' }), /only boot\.html/);
    for (const line of [' @@include js/a.js@@', '@@include js/a.js@@ ', '@@include js/a.js', '<script>@@include js/a.js@@</script>']) stops(`sharing or breaking its line: "${line}"`, line + '\n', one, /alone on its line|not a file name/);
} finally { rmSync(root, { recursive: true, force: true }); }

const page = readApp();
ck('the app joins, with nothing left over', page.includes('</html>') && !page.includes('@@include'));
const names = [...readFileSync(join(APP_DIR, 'boot.html'), 'utf8').matchAll(/^@@include (.+)@@$/gm)].map((m) => m[1]);
ck('it has pieces', names.length > 0);
for (const f of names) {
    const text = readFileSync(join(APP_DIR, 'src', f), 'utf8');
    ck(`src/${f}: in the page once`, page.split(text).length === 2);
    if (f.endsWith('.js')) { let err = ''; try { new vm.Script(text, { filename: f }); } catch (e) { err = e.message; } ck(`src/${f}: parses alone`, !err, err); }
    if (f.endsWith('.js')) ck(`src/${f}: doesn't end the page's script`, !/<\/script\b/i.test(text));
    if (f.endsWith('.css')) ck(`src/${f}: doesn't end the page's styles`, !/<\/style\b/i.test(text));
}
const build = readFileSync(join(APP_DIR, 'build-offline.mjs'), 'utf8');
ck('a piece not added to git marks the build', /git\('ls-files', '--others', '--', 'src'\)/.test(build) && /dirty \|\| unadded \? ' \+ local changes'/.test(build));
ck('no test reads boot.html without its pieces', readdirSync(APP_DIR).filter((f) => /^test-.*\.mjs$/.test(f) && f !== 'test-assemble.mjs')
    .every((f) => !/(readFileSync|readFile|read)\([^\n]*?(__dirname, |HERE, |'\.\/|\(|app\/)'?boot\.html'/.test(readFileSync(join(APP_DIR, f), 'utf8').replace(/dist\/boot\.html/g, ''))));

console.log(`\nASSEMBLE: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
