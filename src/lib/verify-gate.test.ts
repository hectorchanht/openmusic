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
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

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

// Hector's ruling (2026-12-28, commit b8e0cb35): before OpenMusic ships, a real boot walks
// home -> tap -> NowPlaying, tries to break it, and goes red if playback ever stops or a size
// budget is passed. The pins above only look for words, and those words are also in the
// script's comments, so these cases run the real scripts/verify.mjs with a stand-in browser
// (no Chrome, no waiting) and check what it does.
const STUB_BROWSER = `
export const sleep = async () => {};
const mode = process.env.STUB_MODE;
export function launchChrome(_name, { onEvent } = {}) {
	const text = 'Home Library Search Settings Verify probe by Probe, ready to play' +
		(mode === 'stopped-zh' ? ' 播放已停止' : mode === 'stopped-en' ? ' Playback stopped' : '');
	return {
		send: async () => ({ result: { data: '' } }),
		connectFirstPage: async () => {
			if (mode === 'page-error') onEvent({ method: 'Runtime.exceptionThrown', params: {} });
		},
		ev: async (js) => {
			if (js === 'document.body.innerText') return text;
			if (js.includes("getItem('openmusic:player:v1')")) return mode === 'queue-lost' ? null : '{"queue":["verifyprobe"]}';
			if (js.includes("querySelector('.np')")) return mode !== 'no-nowplaying';
			if (js.includes('getBoundingClientRect')) return { x: 1, y: 1 };
			if (js.includes("querySelector('audio')")) return { src: true, paused: false, readyState: 4 };
			return true;
		},
		finish: async () => {}
	};
}
`;

type Item = { name: string; ok: boolean };

function runVerify(mode: string, { env = {}, args = ['--no-build'] }: { env?: Record<string, string>; args?: string[] } = {}) {
	const tree = mkdtempSync(join(tmpdir(), 'verify-gate-'));
	const put = (p: string, body: string) => {
		mkdirSync(dirname(join(tree, p)), { recursive: true });
		writeFileSync(join(tree, p), body);
	};
	try {
		put('package.json', '{"type":"module"}');
		put('scripts/headless-chrome.mjs', STUB_BROWSER);
		put(
			'scripts/size-budget.mjs',
			'export const BUDGETS = { firstDownloadGzKb: 370, precacheGzKb: 1200 };\n' +
				'export const measure = () => ({ firstKb: 350, firstFiles: 1, precacheKb: 1050, precacheFiles: 1 });\n'
		);
		put('.svelte-kit/cloudflare/_worker.js', '');
		put('build/index.html', '<main></main>');
		// `pnpm --version` works, `pnpm build` fails: only a run without --no-build gets here.
		put('bin/pnpm', '#!/bin/sh\n[ "$1" = "--version" ] && exit 0\nexit 7\n');
		chmodSync(join(tree, 'bin/pnpm'), 0o755);
		copyFileSync(join(root, 'scripts/verify.mjs'), join(tree, 'scripts/verify.mjs'));
		const { VERIFY_BUDGET_FIRST_KB: _f, VERIFY_BUDGET_PRECACHE_KB: _p, ...clean } = process.env;
		const run = spawnSync(process.execPath, [join(tree, 'scripts/verify.mjs'), ...args, '--evidence-dir', join(tree, 'out')], {
			env: { ...clean, CHROME: 'stub', STUB_MODE: mode, PATH: `${join(tree, 'bin')}${delimiter}${process.env.PATH}`, ...env },
			encoding: 'utf8',
			timeout: 20_000
		});
		const report = join(tree, 'out', 'report.json');
		const items: Item[] = existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')).items : [];
		return { status: run.status, items, failed: items.filter((i) => !i.ok).map((i) => i.name), output: run.stdout + run.stderr };
	} finally {
		rmSync(tree, { recursive: true, force: true });
	}
}

describe('VERIFY-GATE behaviour: scripts/verify.mjs goes red when it must', () => {
	it('a healthy app passes, and every step of the ruling was checked', () => {
		const run = runVerify('healthy');
		expect(run.status, run.output).toBe(0);
		expect(run.items.map((i) => i.name)).toEqual(
			expect.arrayContaining([
				'build succeeds',
				'budget: first download',
				'budget: SW precache',
				'boot: home renders main + nav',
				'boot: tap track engages player (nowbar + audio)',
				'boot: NowPlaying expands (lazy chunk loads)',
				'break: Escape mid-flow keeps shell + nowbar',
				'break: double-tap same track, no crash, one player',
				'break: weird search input, no crash, no injection',
				'break: legacy + corrupt localStorage still boots',
				'red line: playback never stopped (after tap)',
				'red line: playback never stopped (after Escape)',
				'red line: playback never stopped (after double-tap)',
				'red line: playback never stopped (legacy storage restore)',
				'no uncaught page errors in whole run'
			])
		);
	}, 30_000);

	it.each([
		['stopped-zh', 'red line: playback never stopped (after tap)'],
		['stopped-en', 'red line: playback never stopped (after tap)'],
		['queue-lost', 'red line: playback never stopped (after tap)'],
		['no-nowplaying', 'boot: NowPlaying expands (lazy chunk loads)'],
		['page-error', 'no uncaught page errors in whole run']
	])('%s exits 1', (mode, item) => {
		const run = runVerify(mode);
		expect(run.status, run.output).toBe(1);
		expect(run.failed).toContain(item);
	}, 30_000);

	it.each([
		['VERIFY_BUDGET_FIRST_KB', 'budget: first download'],
		['VERIFY_BUDGET_PRECACHE_KB', 'budget: SW precache']
	])('over budget exits 1 (%s=1)', (name, item) => {
		const run = runVerify('healthy', { env: { [name]: '1' } });
		expect(run.status, run.output).toBe(1);
		expect(run.failed).toEqual([item]);
	}, 30_000);

	it('a failed build exits 1', () => {
		const run = runVerify('healthy', { args: [] });
		expect(run.status, run.output).toBe(1);
		expect(run.output).toContain('FAIL  build succeeds');
	}, 30_000);

	it('the budgets are not raised past the ruling (370 / 1200 KB gz); going lower is fine', () => {
		const script = read('scripts/size-budget.mjs');
		expect(Number(script.match(/firstDownloadGzKb: (\d+)/)?.[1])).toBeLessThanOrEqual(370);
		expect(Number(script.match(/precacheGzKb: (\d+)/)?.[1])).toBeLessThanOrEqual(1200);
	});

	it('no deploy path can ignore a red verify', () => {
		expect(JSON.parse(read('package.json')).scripts.deploy).toMatch(/&& pnpm verify && .*wrangler pages deploy/);
		const wf = read('.github/workflows/web-deploy.yml');
		// The whole step is this one line: not commented out, no `|| true`, no `if:` under it.
		expect(wf).toMatch(/^ {6}- run: pnpm verify\n {6}- /m);
		expect(wf).not.toContain('continue-on-error');
	});
});
