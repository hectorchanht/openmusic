// VERIFY-GATE: the pre-ship verify script (Hector 2026-12-28, Dawn Checklist
// Gate) stays wired into every deploy path — a red verify cannot ship, and a
// refactor cannot quietly drop it. Cloudflare Pages builds cannot boot
// Chrome, so this pin (run by test:gate inside the Pages build) is what
// guards the wiring there; `pnpm deploy` and web-deploy run verify for real.
// The checklist text is internal, so it lives outside this public repo: the
// dawn-gate check refuses `.claude/` and internal markdown. The last test runs
// that check here, so a file it refuses also turns the deploy build red.
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('VERIFY-GATE wiring', () => {
	const pkg = JSON.parse(read('package.json'));

	it('pnpm verify runs the verify script', () => {
		expect(pkg.scripts.verify).toBe('node scripts/verify.mjs');
		expect(existsSync(join(root, 'scripts/verify.mjs'))).toBe(true);
	});

	it('pnpm deploy verifies before wrangler', () => {
		const d: string = pkg.scripts.deploy;
		expect(d).toContain('pnpm verify');
		expect(d.indexOf('pnpm verify')).toBeLessThan(d.indexOf('wrangler pages deploy'));
	});

	it('the web-deploy workflow verifies before build/deploy', () => {
		const wf = read('.github/workflows/web-deploy.yml');
		expect(wf).toContain('- run: pnpm verify');
		expect(wf.indexOf('pnpm verify')).toBeLessThan(wf.indexOf('- run: npx wrangler pages deploy'));
	});

	it('verify keeps the never-stop red line and the budget fixture', () => {
		const script = read('scripts/verify.mjs');
		expect(script).toContain('播放已停止');
		expect(script).toContain('VERIFY_BUDGET_FIRST_KB');
		expect(script).toContain('evidence');
	});

	it('dawn-gate accepts every tracked path', () => {
		// The check reads names only, so empty files at the tracked paths are enough.
		// Untracked local folders (.claude/worktrees, node_modules) stay out, as in CI.
		const paths = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
		expect(paths).toContain('.github/dawn-gate/check.py');
		const tree = mkdtempSync(join(tmpdir(), 'dawn-gate-'));
		try {
			for (const p of paths) {
				mkdirSync(dirname(join(tree, p)), { recursive: true });
				writeFileSync(join(tree, p), '');
			}
			const gate = spawnSync('python3', [join(root, '.github/dawn-gate/check.py'), tree], { encoding: 'utf8' });
			expect(gate.error).toBeUndefined();
			expect(gate.status, gate.stdout + gate.stderr).toBe(0);
		} finally {
			rmSync(tree, { recursive: true, force: true });
		}
	}, 20_000); // a real python process and ~1,400 small files: allow for a loaded host
});
