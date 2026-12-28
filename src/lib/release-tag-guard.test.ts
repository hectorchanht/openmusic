// RELEASE-TAG-GUARD (conv-448): every release ships under a NEW, strictly newer tag, or the
// release job fails. Seeded-reuse cases MUST fail; the wiring cases fail if either release
// workflow stops calling the guard before it tags / builds / publishes.
import { describe, it, expect, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkReleaseTag } from '../../scripts/release-tag-guard.mjs';

// These tests start real node processes (2.5 s at load 35); the limit only stops a hang.
vi.setConfig({ testTimeout: 20_000 });

/** The failure reason, or '' when the guard passed (so a wrong pass fails the match). */
const reasonOf = (r: ReturnType<typeof checkReleaseTag>) => (r.ok ? '' : r.reason);

const ROOT = resolve(__dirname, '../..');
const GUARD = join(ROOT, 'scripts/release-tag-guard.mjs');
const RELEASES = ['v4.34', 'v4.35', 'v4.36'];

function runCli(tag: string, releases: string[], tags?: string[]) {
	const dir = mkdtempSync(join(tmpdir(), 'rtg-'));
	writeFileSync(join(dir, 'rel.txt'), releases.join('\n'));
	const args = [GUARD, '--tag', tag, '--releases-file', join(dir, 'rel.txt')];
	if (tags) {
		writeFileSync(join(dir, 'tags.txt'), tags.join('\n'));
		args.push('--tags-file', join(dir, 'tags.txt'));
	}
	return spawnSync(process.execPath, args, { encoding: 'utf8' });
}

describe('RELEASE-TAG-GUARD rules', () => {
	it('passes a new, strictly newer tag', () => {
		expect(checkReleaseTag({ tag: 'v4.37', releaseTags: RELEASES })).toEqual({ ok: true, previous: 'v4.36' });
	});
	it('passes the first release ever', () => {
		expect(checkReleaseTag({ tag: 'v1.0', releaseTags: [] }).ok).toBe(true);
	});
	it('fails a reused tag (already has a release)', () => {
		const r = checkReleaseTag({ tag: 'v4.35', releaseTags: RELEASES });
		expect(r.ok).toBe(false);
		expect(reasonOf(r)).toMatch(/tag reuse/);
	});
	it('fails a tag equal to the previous release (v4.36 == v4.36.0)', () => {
		const r = checkReleaseTag({ tag: 'v4.36.0', releaseTags: RELEASES });
		expect(r.ok).toBe(false);
		expect(reasonOf(r)).toMatch(/equals the previous release 'v4.36'/);
	});
	it('fails a tag older than the previous release', () => {
		const r = checkReleaseTag({ tag: 'v4.9', releaseTags: [...RELEASES, 'v4.10'] });
		expect(r.ok).toBe(false);
		expect(reasonOf(r)).toMatch(/older than the previous release 'v4.36'/);
	});
	it('fails a non-semver tag', () => {
		expect(checkReleaseTag({ tag: 'latest', releaseTags: RELEASES }).ok).toBe(false);
	});
	it('fails an already-claimed git tag when requireUnclaimed', () => {
		const r = checkReleaseTag({ tag: 'v4.37', releaseTags: RELEASES, existingTags: ['v4.37'], requireUnclaimed: true });
		expect(r.ok).toBe(false);
		expect(reasonOf(r)).toMatch(/already exists/);
	});
});

describe('RELEASE-TAG-GUARD CLI (seeded reuse must exit non-zero)', () => {
	it('seeded reuse → exit 1 with ::error::', () => {
		const p = runCli('v4.36', RELEASES);
		expect(p.status).toBe(1);
		expect(p.stderr).toMatch(/::error::release-tag-guard: .*tag reuse/);
	});
	it('seeded claimed tag → exit 1', () => {
		expect(runCli('v4.37', RELEASES, ['v4.36', 'v4.37']).status).toBe(1);
	});
	it('new tag → exit 0', () => {
		const p = runCli('v4.37', RELEASES, ['v4.36']);
		expect(p.status).toBe(0);
		expect(p.stdout).toMatch(/v4.37 is new \(previous release: v4.36\)/);
	});
});

describe('RELEASE-TAG-GUARD wiring (both release paths call the guard first)', () => {
	const wf = (f: string) => readFileSync(join(ROOT, '.github/workflows', f), 'utf8');
	it('android-main.yml guards before claiming the tag', () => {
		const y = wf('android-main.yml');
		const guard = y.indexOf('scripts/release-tag-guard.mjs');
		expect(guard).toBeGreaterThan(-1);
		expect(y).toMatch(/release-tag-guard\.mjs[^\n]*--tags-file/);
		expect(guard).toBeLessThan(y.indexOf('git push origin "$TAG"'));
	});
	it('android-main.yml rolls back the claimed tag on failure AND cancel', () => {
		expect(wf('android-main.yml')).toMatch(/if: \(failure\(\) \|\| cancelled\(\)\) && env\.TAG != ''/);
	});
	it('android-release.yml guards before building and publishing', () => {
		const y = wf('android-release.yml');
		const guard = y.indexOf('scripts/release-tag-guard.mjs');
		expect(guard).toBeGreaterThan(-1);
		expect(guard).toBeLessThan(y.indexOf('- name: Build native SPA'));
		expect(guard).toBeLessThan(y.indexOf('uses: softprops/action-gh-release'));
	});
});
