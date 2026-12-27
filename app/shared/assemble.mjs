/**
 * Joins the app's source files into one page.
 *
 * boot.html is the frame. A line in it that reads
 *
 *     @@include js/tools/notes.js@@
 *
 * stands for the text of src/js/tools/notes.js, exactly as it is. The build,
 * the dev server and the tests all go through here (SPLIT_DESIGN.md).
 *
 * The pieces are not modules: they share one script, so any function can call
 * any other, and the order of the lines in boot.html matters.
 *
 * Every mistake stops the build: a piece that is missing, listed twice, not
 * listed, outside src/, or without a line break at its end.
 */
import { readFileSync, readdirSync, realpathSync, existsSync } from 'node:fs';
import { join, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

const LINE = /^@@include ([^\n]*)@@$/;
const NAME = /^(?:[a-z0-9][a-z0-9-]*\/)*[a-z0-9][a-z0-9-]*\.(?:js|css|html)$/;

/** Every file under dir, as paths from it with "/". Finder's .DS_Store is ignored. */
function filesUnder(dir, base = '') {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.name === '.DS_Store' ? []
        : e.isDirectory() ? filesUnder(join(dir, e.name), base + e.name + '/') : [base + e.name]);
}

/** Replace each include line of `frame` with its file from srcDir. */
export function assemble(frame, srcDir = join(APP_DIR, 'src')) {
    const used = new Set();
    const page = frame.split(/(?<=\n)/).map((line) => {
        const m = LINE.exec(line.replace(/\n$/, ''));
        if (!m) {
            if (line.includes('@@include')) throw new Error('boot.html: an include must be alone on its line, as "@@include path@@": ' + line.trim().slice(0, 120));
            return line;
        }
        const name = m[1];
        if (!NAME.test(name)) throw new Error(`boot.html: "${name}" is not a file name inside src/ (small letters, digits and "-"; .js, .css or .html)`);
        if (used.has(name)) throw new Error(`boot.html: src/${name} is listed twice`);
        used.add(name);
        const path = join(srcDir, name);
        if (!existsSync(path)) throw new Error(`boot.html lists src/${name}, which does not exist`);
        if (!realpathSync(path).startsWith(realpathSync(srcDir) + sep)) throw new Error(`src/${name} is a link to a file outside src/`);
        const text = readFileSync(path, 'utf8');
        if (!text.endsWith('\n')) throw new Error(`src/${name} must end with a line break`);
        if (text.includes('@@include')) throw new Error(`src/${name}: only boot.html can include files`);
        return text;
    }).join('');
    const extra = filesUnder(srcDir).filter((f) => !used.has(f));
    if (extra.length) throw new Error('in src/ but not listed in boot.html: ' + extra.join(', '));
    return page;
}

/** The whole page's source, as one text. Tests read the app through this. */
export function readApp() {
    return assemble(readFileSync(join(APP_DIR, 'boot.html'), 'utf8'));
}

/** Vite plugin: joins boot.html before anything else, and reloads the dev server when a piece changes. */
export function includeParts() {
    return {
        name: 'safekeep-include-parts',
        transformIndexHtml: {
            order: 'pre',
            handler: (html, ctx) => /(^|[\\/])boot\.html$/.test(ctx.filename) ? assemble(html) : html,
        },
        configureServer(server) {
            const src = join(APP_DIR, 'src') + sep;
            server.watcher.on('all', (_event, file) => { if (file.startsWith(src)) server.ws.send({ type: 'full-reload' }); });
        },
    };
}
