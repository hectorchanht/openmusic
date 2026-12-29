// DEPLOY-GATE: every OpenMusic deploy path runs the shared Dawn Deploy Gate on the build
// output before anything reaches Cloudflare (Hector's law 2026-11-19: nothing ships
// without a PASS). Pins the wiring so a refactor cannot quietly drop the gate.
import { describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
// Runs the CORS probe guard (Hector's 49e4ea8c ruling) in `pnpm test:gate`, which selects this file
// and the DEPLOY-GATE name. Without this import only the full suite runs it, and no deploy does.
import './health/cors-probe.test';
// Same for the toast border guard (Hector's ruling 2026-11-23 03:05, 8f8cdeb6).
import './components/toast-accent-border.test';

// These tests start real node processes (2.5 s at load 35); the limit only stops a hang.
vi.setConfig({ testTimeout: 20_000 });

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('DEPLOY-GATE wiring', () => {
	const pkg = JSON.parse(read('package.json'));
	const cfg = JSON.parse(read('.deploy-gate.json'));
	const script = read('scripts/deploy-gate.mjs');

	it('the build (what Cloudflare Pages runs) ends with the gate', () => {
		expect(pkg.scripts.build).toMatch(/^vite build && node scripts\/size-budget\.mjs && node scripts\/deploy-gate\.mjs$/);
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

	// openmusic-pages-build-skips-test-gate-2026-12-25: a push to main deploys through the Pages
	// build alone. Runs the real script with a stub `pnpm` that records its args and exits 7.
	function runGate(env: Record<string, string>) {
		const bin = mkdtempSync(join(tmpdir(), 'deploy-gate-stub-'));
		try {
			const log = join(bin, 'calls');
			writeFileSync(join(bin, 'pnpm'), `#!/bin/sh\necho "$@" >> "${log}"\nexit 7\n`);
			chmodSync(join(bin, 'pnpm'), 0o755);
			const { CF_PAGES: _cf, DEPLOY_GATE: _dg, ...clean } = process.env;
			const run = spawnSync(process.execPath, [join(root, 'scripts/deploy-gate.mjs')], {
				env: { ...clean, ...env, PATH: `${bin}${delimiter}${process.env.PATH}` },
				encoding: 'utf8'
			});
			return { status: run.status, calls: existsSync(log) ? readFileSync(log, 'utf8').trim() : '' };
		} finally {
			rmSync(bin, { recursive: true, force: true });
		}
	}

	it('a red test:gate fails the Cloudflare Pages build', () => {
		expect(runGate({ CF_PAGES: '1' })).toEqual({ status: 7, calls: 'test:gate' });
	});

	it('a local build does not run test:gate', () => {
		expect(runGate({})).toEqual({ status: 0, calls: '' });
	});

	it('allowlists stay deliberate: no md ships, only assetlinks under .well-known', () => {
		expect(cfg.allow_md).toEqual([]);
		expect(cfg.allow_dot).toEqual(['.well-known/assetlinks.json']);
	});
});
