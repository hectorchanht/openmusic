// DEPLOY-GATE: every OpenMusic deploy path runs the shared Dawn Deploy Gate on the build
// output before anything reaches Cloudflare (Hector's law 2026-11-19: nothing ships
// without a PASS). Pins the wiring so a refactor cannot quietly drop the gate.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('DEPLOY-GATE wiring', () => {
	const pkg = JSON.parse(read('package.json'));
	const cfg = JSON.parse(read('.deploy-gate.json'));
	const script = read('scripts/deploy-gate.mjs');

	it('the build (what Cloudflare Pages runs) ends with the gate', () => {
		expect(pkg.scripts.build).toMatch(/^vite build && node scripts\/deploy-gate\.mjs$/);
	});

	it('pnpm deploy forces the gate on before wrangler', () => {
		const d: string = pkg.scripts.deploy;
		expect(d).toContain('DEPLOY_GATE=1 pnpm build');
		expect(d.indexOf('DEPLOY_GATE=1 pnpm build')).toBeLessThan(d.indexOf('wrangler pages deploy'));
	});

	it('the web-deploy workflow builds with the gate on', () => {
		const wf = read('.github/workflows/web-deploy.yml');
		expect(wf).toMatch(/- run: pnpm build\n\s+env:\n\s+DEPLOY_GATE: '1'/);
	});

	it('runs on every Cloudflare build and fails closed', () => {
		expect(script).toContain('process.env.CF_PAGES');
		expect(script).toMatch(/GATE_REF = '[0-9a-f]{40}'/);
		expect(script).toContain('hectorchanht/dawn-test-kit/${GATE_REF}/deploy-gate/deploy_gate.py');
		expect(script.match(/process\.exit\(1\)/g)?.length).toBe(2); // missing output, gate unfetchable
		expect(script).toContain('e.status : 1)'); // gate FAIL or crash fails the build
	});

	it('allowlists stay deliberate: no md ships, only assetlinks under .well-known', () => {
		expect(cfg.allow_md).toEqual([]);
		expect(cfg.allow_dot).toEqual(['.well-known/assetlinks.json']);
	});
});
