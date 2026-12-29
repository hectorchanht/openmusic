#!/usr/bin/env node
// Drift scan: lists dead-code candidates for the periodic drift sweep (src/lib/docs-drift.test.ts holds
// the pinned results). Read-only, tracked files only, a few seconds.
//   node scripts/drift-scan.mjs
// Every line is a CANDIDATE: a static scan cannot see a name built at runtime. Confirm before deleting.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter((f) => f && existsSync(f));
const text = new Map(
	files
		.filter((f) => /\.(ts|svelte|mjs|js|yml|html|kt|java|jsonc?|gradle)$/.test(f) && f !== 'pnpm-lock.yaml')
		.map((f) => [f, readFileSync(f, 'utf8')])
);
/** @param {string} f */
const isTest = (f) => f.includes('.test.');
/** @param {string} s */
const stem = (s) => basename(s.split('?')[0]).replace(/(\.svelte\.ts|\.ts|\.js|\.svelte|\.mjs)$/, '');
/** @param {string} label @param {string[]} items */
const show = (label, items) => console.log(`\n${label}: ${items.length}${items.map((i) => `\n  ${i}`).join('')}`);

// 1. src/lib modules that no shipped file imports (matched by file name, so a shared name can hide one).
const prod = new Set();
const tests = new Set();
for (const [f, t] of text) {
	for (const m of t.matchAll(/(?:from\s*|import\s*\(\s*|import\s+|new URL\(\s*)['"]([^'"\n]+)['"]/g)) (isTest(f) ? tests : prod).add(stem(m[1]));
}
show(
	'modules with no shipped import',
	[...text.keys()]
		.filter((f) => /^src\/lib\/(?!data\/).*\.(ts|svelte)$/.test(f) && !isTest(f) && !f.endsWith('.d.ts') && !prod.has(stem(f)))
		.map((f) => `${f} (${tests.has(stem(f)) ? 'tests only' : 'nowhere'})`)
);

// 2. i18n keys with no literal use; a family built at runtime (`glossary.${id}`) is left out.
const shipped = [...text].filter(([f]) => f.startsWith('src/') && !isTest(f) && !f.startsWith('src/lib/i18n/')).map(([, t]) => t);
const words = new Set(shipped.flatMap((t) => t.match(/[\w.-]+/g) ?? []));
const families = [...new Set(shipped.flatMap((t) => [...t.matchAll(/`([a-z][\w.]*\.)\$\{/gi)].map((m) => m[1])))];
const keys = [...(text.get('src/lib/i18n/en.ts') ?? '').matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1]);
show(`i18n keys with no literal use (of ${keys.length})`, keys.filter((k) => !words.has(k) && !families.some((p) => k.startsWith(p))));

// 3. npm packages and top-level scripts that no other tracked code file names.
const pkg = JSON.parse(text.get('package.json') ?? '{}');
const others = [...text].filter(([f]) => f !== 'package.json').map(([, t]) => t).join('\n');
show('npm packages named only in package.json', Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((d) => !others.includes(d)));
show(
	'scripts nothing names',
	files.filter((f) => /^scripts\/[^/]+$/.test(f) && ![...text].some(([g, t]) => g !== f && t.includes(basename(f))))
);
