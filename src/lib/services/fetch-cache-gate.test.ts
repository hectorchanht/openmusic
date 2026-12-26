import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// FETCH-CACHE-GATE lint (conv-673/674): in client code every fetch is either memoised or says, in
// writing, why not. `apiFetch(url)` is memoised by default. Red when:
//  - a raw `fetch(` has no `// no-cache: <reason>` on the line(s) right above it;
//  - an apiFetch GET turns the memo off by accident (credentials / headers / cache) without `noCache`;
//  - `noCache` has no real reason;
//  - docs/fetch-cache-inventory.md is out of date (UPDATE_FETCH_INVENTORY=1 rewrites it).
// Server code (routes/api, proxy, auth core, hooks) has its own edge cache and is not covered.
const ROOT = 'src';
const INVENTORY = 'docs/fetch-cache-inventory.md';
const SKIP = [/\.test\.ts$/, /^src\/routes\/api\//, /^src\/lib\/proxy\//, /^src\/lib\/auth\//, /^src\/hooks\./, /^src\/service-worker\.ts$/, /^src\/app\.html$/];
// The two modules that ARE the seam.
const SEAM = ['src/lib/services/api-base.ts', 'src/lib/services/fetch-cache.ts'];

export interface Site { file: string; what: string; kind: 'memoised' | 'write' | 'opt-out' | 'BAD'; why: string }

function files(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const p = join(dir, e.name);
		return e.isDirectory() ? files(p) : /\.(ts|svelte)$/.test(e.name) ? [p] : [];
	});
}

/** Source with comments blanked (same length), so prose about fetch() is not a call site. */
function blankComments(src: string): string {
	return src.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(^|[^:'"`\\])\/\/[^\n]*/g, (m, pre = '') => pre + m.slice(pre.length).replace(/[^\n]/g, ' '));
}
/** The argument text of the call whose `(` is at `open`. */
function argsAt(code: string, open: number): string {
	let depth = 0;
	for (let i = open; i < code.length; i++) {
		if (code[i] === '(') depth++;
		else if (code[i] === ')' && --depth === 0) return code.slice(open + 1, i);
	}
	return code.slice(open + 1);
}
function reasonAbove(src: string, at: number): string | null {
	const lines = src.slice(0, at).split('\n');
	for (let i = lines.length - 2; i >= 0 && /^\s*\/\//.test(lines[i]); i--) {
		const m = lines[i].match(/\/\/ no-cache: (.+)$/);
		if (m) return m[1].trim();
	}
	return null;
}

export function scan(file: string, src: string): Site[] {
	const code = blankComments(src);
	const out: Site[] = [];
	for (const m of code.matchAll(/(?<![\w.$])(apiFetch|memoFetch|fetch|CapacitorHttp\.\w+)\(/g)) {
		const fn = m[1];
		const args = argsAt(code, m.index + m[0].length - 1);
		if (/^\s*\w+\??:/.test(args)) continue; // a declaration
		const what = `${fn}(${args.replace(/\s+/g, ' ').trim().replace(/^(.{70}).+$/, '$1…')})`;
		const add = (kind: Site['kind'], why: string) => out.push({ file, what, kind, why });
		if (fn === 'memoFetch') add('memoised', '');
		else if (fn === 'apiFetch') {
			const opt = args.match(/noCache:\s*(['"`])(.*?)\1/);
			if (/noCache:/.test(args)) opt && opt[2].trim().length >= 8 ? add('opt-out', opt[2]) : add('BAD', 'noCache needs a written reason');
			else if (/method:\s*['"](POST|PUT|PATCH|DELETE)/.test(args)) add('write', '');
			else if (/credentials:|headers|\bcache:/.test(args)) add('BAD', 'these options skip the memo: add noCache with the reason');
			else add('memoised', '');
		} else {
			const why = reasonAbove(src, m.index);
			if (why && why.length >= 8) add('opt-out', why);
			else if (/method:\s*['"](POST|PUT|PATCH|DELETE)/.test(args)) add('write', '');
			else add('BAD', 'use apiFetch / memoFetch, or write `// no-cache: <reason>` above it');
		}
	}
	return out;
}

const sites = files(ROOT)
	.map((f) => f.split('\\').join('/'))
	.filter((f) => !SKIP.some((s) => s.test(f)) && !SEAM.includes(f))
	.sort()
	.flatMap((f) => scan(f, readFileSync(f, 'utf-8')));

function render(all: Site[]): string {
	const count = (k: Site['kind']) => all.filter((s) => s.kind === k).length;
	const cell = (s: string) => s.replace(/\|/g, '\\|');
	return [
		'# Fetch cache inventory',
		'',
		'Generated: `UPDATE_FETCH_INVENTORY=1 pnpm vitest --run src/lib/services/fetch-cache-gate.test.ts`. Do not edit by hand.',
		'Client code only; the server routes have their own edge cache. Rules: `src/lib/services/fetch-cache.ts`.',
		'',
		`${all.length} call sites: ${count('memoised')} memoised, ${count('write')} writes, ${count('opt-out')} opted out with a reason.`,
		'',
		'| File | Call | Cache | Reason |',
		'|---|---|---|---|',
		...all.map((s) => `| ${s.file} | \`${cell(s.what)}\` | ${s.kind} | ${cell(s.why)} |`),
		''
	].join('\n');
}

describe('FETCH-CACHE-GATE every client fetch is memoised or says why not', () => {
	it('no uncached call site without a written reason', () => {
		expect(sites.length).toBeGreaterThan(50); // the scan really found the call sites
		expect(sites.filter((s) => s.kind === 'BAD').map((s) => `${s.file}: ${s.what} — ${s.why}`)).toEqual([]);
	});

	it('the filed inventory matches the code', () => {
		if (process.env.UPDATE_FETCH_INVENTORY) writeFileSync(INVENTORY, render(sites));
		expect(readFileSync(INVENTORY, 'utf-8')).toBe(render(sites));
	});

	it('the lint catches each way of going uncached', () => {
		const kind = (src: string) => scan('x.ts', src).map((s) => s.kind);
		expect(kind("const r = await fetch('/api/x');")).toEqual(['BAD']);
		expect(kind("// no-cache: x\nconst r = await fetch('/api/x');")).toEqual(['BAD']);
		expect(kind("// no-cache: audio bytes on a signed url\nconst r = await fetch(u);")).toEqual(['opt-out']);
		expect(kind("apiFetch('/api/x', { noCache: '' })")).toEqual(['BAD']);
		expect(kind("apiFetch('/api/x', { credentials: 'include' })")).toEqual(['BAD']);
		expect(kind("apiFetch('/api/x', { signal })")).toEqual(['memoised']);
		expect(kind("apiFetch('/api/x', { method: 'POST', body })")).toEqual(['write']);
		expect(kind('// fetch(url) in prose')).toEqual([]);
	});
});
