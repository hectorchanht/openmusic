// PAGES-LOG-GATE: a red Cloudflare build names its failing step without a dashboard login
// (openmusic-check-debt-2026-12-28). Pins the log reader and the workflow that runs it.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deploymentId, failureReport } from '../../scripts/pages-build-log.mjs';

const ID = 'ce55b0c0-7bbc-4b55-83c0-5469cad893a3';
const build = [{ name: 'clone_repo', status: 'success' }, { name: 'build', status: 'failure' }];

describe('PAGES-LOG-GATE', () => {
	it('names the failing test behind a red test:gate', () => {
		const r = failureReport(build, [
			'Executing user command: pnpm build',
			'\u001b[31m FAIL \u001b[39m src/lib/a.test.ts > A > plays',
			'AssertionError: expected 1 to be 2',
			' ❯ src/lib/a.test.ts:12:34',
			' FAIL  src/lib/b.test.ts > B',
			'deploy gate: FAIL - pnpm test:gate is red after 40s (exit 1); nothing deploys',
			'Failed: build command exited with code: 1'
		]);
		expect(r.step).toBe('pnpm test:gate');
		expect(r.title).toBe('pnpm test:gate failed: src/lib/a.test.ts > A > plays (+1 more)');
		expect(r.summary).toContain('AssertionError: expected 1 to be 2');
		expect(r.summary).toContain('src/lib/a.test.ts:12:34');
		expect(r.summary).not.toContain('Executing user command');
	});

	it('names install, vite and output-gate failures, and an unknown one by its stage and last lines', () => {
		expect(failureReport(build, ['ERR_PNPM_OUTDATED_LOCKFILE  Cannot install']).step).toBe('pnpm install');
		expect(failureReport(build, ['error during build:', 'x.svelte: bad']).step).toBe('vite build');
		expect(failureReport(build, ['deploy gate: FAIL - build output missing']).step).toBe('deploy gate (build output)');
		const odd = failureReport([{ name: 'clone_repo', status: 'failure' }], ['cloning', 'remote hung up']);
		expect(odd.step).toBe('Cloudflare stage "clone_repo"');
		expect(odd.summary).toContain('remote hung up');
	});

	it('never publishes a credential value', () => {
		const r = failureReport(build, ['Error: API_TOKEN=abc123 rejected', 'Error: Bearer xyz789']);
		expect(r.summary).not.toMatch(/abc123|xyz789/);
	});

	it('reads the deployment id from the check link, a branch and a bare id only', () => {
		expect(deploymentId(`https://dash.cloudflare.com/?to=/f18/pages/view/openmusic/${ID}`)).toBe(ID);
		expect(deploymentId(`pages-log/${ID}`)).toBe(ID);
		expect(deploymentId(ID)).toBe(ID);
		expect(deploymentId('https://dash.cloudflare.com/')).toBeNull();
	});

	it('the workflow runs it on every red Cloudflare check and may write the result', () => {
		const wf = readFileSync(join(__dirname, '../../.github/workflows/pages-build-log.yml'), 'utf8');
		expect(wf).toMatch(/check_run:\s+types: \[completed\]/);
		expect(wf).toContain("app.slug == 'cloudflare-workers-and-pages'");
		expect(wf).toContain("check_run.conclusion == 'failure'");
		expect(wf).toContain('checks: write');
		expect(wf).toContain('node scripts/pages-build-log.mjs "$TARGET"');
	});
});
