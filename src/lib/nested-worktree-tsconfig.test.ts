// NESTED-WORKTREE-GATE (openmusic-vitest-fails-in-nested-claude-worktree-2026-12-18): a worktree at
// <repo>/.claude/worktrees/<name> must run vitest even when the parent checkout has a tsconfig.json
// but no .svelte-kit/ (never installed). Builds that layout in a temp folder and runs the REAL
// vite.config.ts there on one tiny test; without the tsconfig pins in vite.config.ts it dies at
// startup with "Tsconfig not found".
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const parent = realpathSync(mkdtempSync(join(tmpdir(), 'nested-wt-')));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

describe('NESTED-WORKTREE-GATE', () => {
	it('vitest runs in a nested worktree whose parent checkout was never installed', () => {
		cpSync(join(ROOT, 'tsconfig.json'), join(parent, 'tsconfig.json')); // extends a missing file
		const wt = join(parent, '.claude/worktrees/w');
		mkdirSync(join(wt, 'src'), { recursive: true });
		for (const f of ['package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'svelte.config.js', 'vite.config.ts', 'scripts', 'src/app.html', 'src/lib/services/fetch-cache.ts'])
			cpSync(join(ROOT, f), join(wt, f), { recursive: true });
		symlinkSync(join(ROOT, 'node_modules'), join(wt, 'node_modules'), 'dir');
		writeFileSync(
			join(wt, 'src/probe.test.ts'),
			"import { expect, it } from 'vitest';\nconst n: number = 1;\nit('probe', () => expect(n).toBe(1));\n"
		);
		const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VITEST')));
		const r = spawnSync(process.execPath, [join(ROOT, 'node_modules/vitest/vitest.mjs'), 'run', 'src/probe.test.ts'], {
			cwd: wt,
			encoding: 'utf8',
			env: { ...env, NO_COLOR: '1' },
			timeout: 60_000
		});
		const out = r.stdout + r.stderr;
		expect(out).not.toContain('Tsconfig not found');
		expect(out).toMatch(/Tests\s+1 passed/);
		expect(r.status).toBe(0);
	}, 70_000);
});
