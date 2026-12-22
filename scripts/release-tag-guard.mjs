#!/usr/bin/env node
// Release tag guard (conv-448 — "every release a new tag", Dawn-App-Playbook §F).
//
// Obtainium decides "update available" from the GitHub release TAG. A release that reuses a
// tag, or ships under a tag that is not strictly newer than the previous release, is invisible
// to every installed user: the APK ships, nobody gets it. This guard fails the release job
// BEFORE anything is tagged, built or published.
//
// Rules (checkReleaseTag):
//   1. tag is vMAJOR.MINOR[.PATCH]                       (the versionCode encoding needs it)
//   2. tag does not already carry a GitHub Release       (tag reuse)
//   3. tag != the previous release tag                   (same version re-shipped)
//   4. tag > the highest existing release tag (semver)   (Obtainium only sees "newer")
//   5. with requireUnclaimed: tag does not exist yet as a git tag (main pipeline claims it fresh)
//
// CLI (used by .github/workflows/android-main.yml and android-release.yml):
//   node scripts/release-tag-guard.mjs --tag v4.37 --releases-file rel.txt [--tags-file tags.txt]
//   Files hold one tag name per line. --tags-file turns on rule 5. Exit 1 with ::error:: on fail.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SEMVER_TAG = /^v(\d+)\.(\d+)(?:\.(\d+))?$/;

/** @param {string} tag @returns {[number, number, number] | null} */
export function parseTag(tag) {
	const m = SEMVER_TAG.exec(tag.trim());
	return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

/** @param {[number,number,number]} a @param {[number,number,number]} b */
function cmp(a, b) {
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
	return 0;
}

/**
 * @param {{ tag: string, releaseTags: string[], existingTags?: string[], requireUnclaimed?: boolean }} input
 * @returns {{ ok: true, previous: string | null } | { ok: false, reason: string }}
 */
export function checkReleaseTag({ tag, releaseTags, existingTags = [], requireUnclaimed = false }) {
	const v = parseTag(tag);
	if (!v) return { ok: false, reason: `tag '${tag}' is not a vMAJOR.MINOR[.PATCH] tag` };

	const releases = releaseTags.map((t) => t.trim()).filter(Boolean);
	if (releases.includes(tag)) {
		return { ok: false, reason: `tag '${tag}' already has a GitHub Release — tag reuse; Obtainium would see no update` };
	}

	let previous = null;
	let prevV = null;
	for (const t of releases) {
		const pv = parseTag(t);
		if (pv && (!prevV || cmp(pv, prevV) > 0)) [previous, prevV] = [t, pv];
	}
	if (prevV) {
		const c = cmp(v, prevV);
		if (c === 0) {
			return { ok: false, reason: `tag '${tag}' equals the previous release '${previous}' — Obtainium would see no update` };
		}
		if (c < 0) {
			return { ok: false, reason: `tag '${tag}' is older than the previous release '${previous}' — Obtainium only offers newer tags` };
		}
	}

	if (requireUnclaimed && existingTags.map((t) => t.trim()).includes(tag)) {
		return { ok: false, reason: `tag '${tag}' already exists — a release must claim a NEW tag` };
	}
	return { ok: true, previous };
}

/** @param {string} path */
function readList(path) {
	return readFileSync(path, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
}

/** @param {string[]} argv */
function main(argv) {
	/** @type {Record<string, string>} */
	const args = {};
	for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = argv[i + 1];
	if (!args.tag || !args['releases-file']) {
		console.error('usage: release-tag-guard.mjs --tag vX.Y[.Z] --releases-file FILE [--tags-file FILE]');
		return 2;
	}
	const res = checkReleaseTag({
		tag: args.tag,
		releaseTags: readList(args['releases-file']),
		existingTags: args['tags-file'] ? readList(args['tags-file']) : [],
		requireUnclaimed: Boolean(args['tags-file'])
	});
	if (!res.ok) {
		console.error(`::error::release-tag-guard: ${res.reason}`);
		return 1;
	}
	console.log(`release-tag-guard: ok — ${args.tag} is new (previous release: ${res.previous ?? 'none'})`);
	return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	process.exit(main(process.argv.slice(2)));
}
