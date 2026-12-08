// Checks the relative links in every Markdown file of the repo: the file must
// exist, and a #anchor must match a heading of that file (GitHub's slug rules).
// Web links (http, https, mailto) are not checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.claude']);

function markdownFiles(dir) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            if (!SKIP_DIRS.has(entry.name)) out.push(...markdownFiles(join(dir, entry.name)));
        } else if (entry.name.endsWith('.md')) {
            out.push(join(dir, entry.name));
        }
    }
    return out;
}

// Markdown text without fenced code blocks and inline code spans.
function proseLines(text) {
    let inFence = false;
    return text.split('\n').map((line) => {
        if (/^\s*(```|~~~)/.test(line)) {
            inFence = !inFence;
            return '';
        }
        return inFence ? '' : line;
    });
}

// The anchor GitHub makes from a heading.
export function slug(heading) {
    return heading
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .replace(/\s/g, '-');
}

function anchors(file) {
    const seen = new Map();
    const out = new Set();
    for (const line of proseLines(readFileSync(file, 'utf8'))) {
        const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
        if (!m) continue;
        const base = slug(m[1]);
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        out.add(n === 0 ? base : `${base}-${n}`);
    }
    return out;
}

function links(file) {
    const text = proseLines(readFileSync(file, 'utf8')).join('\n').replace(/`[^`\n]*`/g, '');
    const out = [];
    for (const m of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) out.push(m[1]);
    return out;
}

test('slug follows GitHub rules', () => {
    assert.equal(slug('Rewind (DVR) (`--dvr`)'), 'rewind-dvr---dvr');
    assert.equal(slug('`udp-blocked`: the WebSocket fallback'), 'udp-blocked-the-websocket-fallback');
});

test('relative Markdown links point to files and headings that exist', () => {
    const broken = [];
    for (const file of markdownFiles(ROOT)) {
        for (const link of links(file)) {
            if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
            const [path, anchor] = link.split('#');
            const target = path ? resolve(dirname(file), decodeURIComponent(path)) : file;
            const where = `${relative(ROOT, file)}: ${link}`;
            if (!existsSync(target)) {
                broken.push(`${where} (no such file)`);
                continue;
            }
            if (anchor && target.endsWith('.md') && statSync(target).isFile() && !anchors(target).has(anchor)) {
                broken.push(`${where} (no such heading)`);
            }
        }
    }
    assert.deepEqual(broken, []);
});
