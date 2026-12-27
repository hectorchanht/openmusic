import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import Mic2 from '@lucide/svelte/icons/mic-vocal';
import BusyIcon from './BusyIcon.svelte';
import MenuActionButton from './MenuActionButton.svelte';

// design-lint T28 (conv-558, Dawn-App-Playbook §E "Slow buttons show a spinner") — NO SILENT
// BREAKAGE gate. A button whose tap starts async work is DISABLED and shows a SPINNER IN ITS OWN
// PLACE (icon swapped, same size, label kept) until the reply is back; a greyed button alone is
// never enough. Two halves:
//   1. the shared primitives (BusyIcon, MenuActionButton `busy`) really render that state;
//   2. every async click handler in src/ sits in a file with a pending state (disabled + a
//      spinner / aria-busy marker), or carries `design-lint: skip T28 — <reason>` on its line.
//      Same rule as agent-board tools/design-lint/feedback.js checkT28Static, ported here so a
//      regression fails `pnpm test`, not only the fleet sweep.

describe('T28 busy primitives render disabled + spinner in place', () => {
	it('BusyIcon swaps the icon for the spinner while busy, and back when settled', () => {
		const busy = render(BusyIcon, { props: { busy: true, icon: Mic2, size: 18 } }).body;
		expect(busy).toContain('data-busy-icon');
		expect(busy).toContain('motion-always');
		expect(busy).toMatch(/width:\s*18px/);
		expect(busy).not.toContain('lucide-mic-vocal');
		const idle = render(BusyIcon, { props: { busy: false, icon: Mic2, size: 18 } }).body;
		expect(idle).not.toContain('data-busy-icon');
		expect(idle).toContain('lucide-mic-vocal');
	});

	it('MenuActionButton busy = disabled + aria-busy + spinner + bottom bar, label kept', () => {
		const html = render(MenuActionButton, {
			props: { icon: Mic2, busy: true, children: textSnippet('Retry') }
		}).body;
		// native `disabled` (not just aria-disabled): `\s` before it rules out `aria-disabled`.
		expect(html).toMatch(/<button[^>]*\sdisabled(?:=""|\s|>)/);
		expect(html).toMatch(/aria-busy="true"/);
		expect(html).toContain('data-busy-icon');
		expect(html).toContain('busy-bar');
		expect(html).toContain('Retry');
	});

	it('MenuActionButton idle = enabled, no spinner, no bar', () => {
		const html = render(MenuActionButton, {
			props: { icon: Mic2, children: textSnippet('Retry') }
		}).body;
		expect(html).not.toMatch(/<button[^>]*\sdisabled[\s>=]/);
		expect(html).not.toContain('aria-busy');
		expect(html).not.toContain('data-busy-icon');
		expect(html).not.toContain('busy-bar');
	});
});

// A Svelte 5 snippet for SSR children: (renderer) => push text.
function textSnippet(text: string) {
	return ((r: { push: (s: string) => void }) => r.push(text)) as unknown as import('svelte').Snippet;
}

// ---- 2. repo-wide static gate (port of feedback.js checkT28Static) ----
const PENDING = /aria-busy|spinner|Spinner|loader|\bLoading\b|isLoading|\bloading\b|\bpending\b|isPending|\bbusy\b|submitting|saving|\bsending\b/;
const DISABLED = /disabled/;
const KEEP = /design-lint:\s*skip|data-design-lint\s*=\s*["']skip/;

function clickHandlers(src: string): { line: number; expr: string }[] {
	const out: { line: number; expr: string }[] = [];
	const res = [/\bon:click=\{/g, /\bonclick=\{/g, /\bonClick=\{/g, /addEventListener\(\s*['"]click['"]\s*,\s*/g, /\.onclick\s*=\s*/g];
	for (const re of res)
		for (const m of src.matchAll(re)) {
			const at = (m.index ?? 0) + m[0].length;
			out.push({ line: src.slice(0, m.index).split('\n').length, expr: src.slice(at, at + 400) });
		}
	return out.sort((a, b) => a.line - b.line);
}
function isAsyncHandler(expr: string, src: string): boolean {
	if (/^\s*async\b/.test(expr)) return true;
	const head = expr.split(/[}\n]/)[0];
	const name = (head.match(/^\s*([A-Za-z_$][\w$]*)\s*(?:[,)}"]|$)/) || head.match(/=>\s*(?:\{\s*)?(?:void\s+)?([A-Za-z_$][\w$]*)\s*\(/) || [])[1];
	if (!name || /^(true|false|null|undefined|function)$/.test(name)) return false;
	const esc = name.replace(/\$/g, '\\$');
	return new RegExp(`async\\s+function\\s+${esc}\\b|\\b${esc}\\s*=\\s*async\\b|\\basync\\s+${esc}\\s*\\(|\\b${esc}\\s*:\\s*async\\b`).test(src);
}
function walk(dir: string, out: string[] = []): string[] {
	for (const n of readdirSync(dir)) {
		const p = join(dir, n);
		if (statSync(p).isDirectory()) walk(p, out);
		else if (/\.svelte$/.test(n)) out.push(p);
	}
	return out;
}

describe('T28 static gate: every async click handler has a pending state or a reasoned skip', () => {
	it('no src/ file has an async click handler without disabled + spinner/aria-busy', () => {
		const hits: string[] = [];
		for (const f of walk('src')) {
			const src = readFileSync(f, 'utf-8');
			if (PENDING.test(src) && DISABLED.test(src)) continue;
			const lines = src.split('\n');
			for (const h of clickHandlers(src))
				if (!KEEP.test(lines[h.line - 1] ?? '') && isAsyncHandler(h.expr, src)) hits.push(`${relative('.', f)}:${h.line}`);
		}
		expect(hits).toEqual([]);
	});

	it('every design-lint skip names its rule (T28, T36, T37) AND a reason', () => {
		const bad: string[] = [];
		for (const f of walk('src')) {
			readFileSync(f, 'utf-8')
				.split('\n')
				.forEach((l, i) => {
					if (KEEP.test(l) && !/design-lint:\s*skip\s+T(28|36|37)\s+—\s+\S/.test(l)) bad.push(`${relative('.', f)}:${i + 1}`);
				});
		}
		expect(bad).toEqual([]);
	});
});
