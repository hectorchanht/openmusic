// VERIFY-GATE: the pre-ship verify skill (Hector 2026-12-28, Dawn Checklist
// Gate) stays wired into every deploy path — a red verify cannot ship, and a
// refactor cannot quietly drop it. Cloudflare Pages builds cannot boot
// Chrome, so this pin (run by test:gate inside the Pages build) is what
// guards the wiring there; `pnpm deploy` and web-deploy run verify for real.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('VERIFY-GATE wiring', () => {
	const pkg = JSON.parse(read('package.json'));

	it('pnpm verify runs the verify script', () => {
		expect(pkg.scripts.verify).toBe('node scripts/verify.mjs');
		expect(existsSync(join(root, 'scripts/verify.mjs'))).toBe(true);
		expect(existsSync(join(root, '.claude/skills/verify/SKILL.md'))).toBe(true);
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
});
