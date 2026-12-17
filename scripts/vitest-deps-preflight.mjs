// Vitest globalSetup — DEVDEPS-GATE on EVERY vitest run, not only `pnpm test:gate`
// (openmusic-worktree-stale-shared-node-modules-2026-12-17). Agents run `pnpm test` and
// `npx vitest run <file>` directly; a worktree that borrows another checkout's node_modules
// (e.g. @dawn-studio/zh-convert 0.5.0 where the lockfile pins v0.8.2) used to go RED deep inside
// a test ("findScriptLeaks is not a function") and the red got waved off as pre-existing.
// Now the run stops before any test with the stale dep's name and the install command.
// Escape hatch for a deliberate offline/partial run: OPENMUSIC_SKIP_DEPS_CHECK=1.
import { resolve } from 'node:path';
import { checkDeps, formatProblems } from './check-deps.mjs';

/** Throws (stopping the whole run) when `root`'s node_modules is missing or stale. @param {string} root */
export function preflight(root) {
	const problems = checkDeps(root);
	if (problems.length) throw new Error(`\n${formatProblems(problems, root)}\n`);
}

export default function setup() {
	if (process.env.OPENMUSIC_SKIP_DEPS_CHECK === '1') return;
	preflight(resolve(import.meta.dirname, '..'));
}
