import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { relative, resolve } from 'node:path';

/**
 * PLAYSTATE-ICON (quick-261122-npicon): every play/pause glyph must be a pure function of the ONE
 * central player state — `class:is-playing={player.playing}` — never a component-local mirror
 * ($state copy, prop, derived alias). The store side (player.playing == real <audio> state) is pinned
 * in player.svelte.test.ts under the same PLAYSTATE-ICON tag. Both run in the deploy gate
 * (`pnpm test:gate`).
 */
const SURFACES = ['NowPlaying.svelte', 'Nowbar.svelte'];

describe('PLAYSTATE-ICON: play/pause glyph wiring reads the central player state only', () => {
	for (const file of SURFACES) {
		it(`${file}: every .play-glyph binds is-playing to player.playing`, () => {
			const src = readFileSync(resolve(__dirname, file), 'utf8');
			const glyphs = src.match(/<span[^>]*class="play-glyph"[^>]*>/g) ?? [];
			expect(glyphs.length).toBeGreaterThan(0);
			for (const tag of glyphs) expect(tag).toMatch(/class:is-playing=\{player\.playing\}/);
		});
	}
});

/**
 * Hector 2026-11-30 (commit 537a8108): no stop, ever, and play/pause is the real sound state.
 * Where each half is guarded, all in `pnpm test:gate`:
 *  - no stop: NO-STOP-EVER in stores/player.svelte.test.ts (stop paths, pause sites, sticky notice)
 *  - the truth itself: PLAYSTATE-ICON in player.svelte.test.ts and services/play-truth.test.ts
 *  - every screen shows that truth, and nothing else writes it: here
 */
describe('PLAYSTATE-ICON: every play/pause button in the app shows the one truth (Hector 2026-11-30)', () => {
	const SRC = resolve(__dirname, '../..');
	const read = (f: string) => readFileSync(resolve(SRC, f), 'utf8');
	const files = readdirSync(SRC, { recursive: true, withFileTypes: true })
		.filter((d) => d.isFile() && /\.(svelte|ts)$/.test(d.name) && !/\.test\.ts$/.test(d.name))
		.map((d) => relative(SRC, resolve(d.parentPath, d.name)).replaceAll('\\', '/'));

	/** Song play/pause buttons drawn as `{#if player.playing}<Pause/>{:else}<Play/>{/if}`. */
	const BRANCHED = [
		'lib/components/CarMode.svelte',
		'lib/components/VideoStage.svelte',
		'routes/tv/+page.svelte'
	];
	/** Pause icons that are not the song's state: a voice-command card, the retag queue. */
	const NOT_THE_SONG = [
		'lib/components/VoiceSheet.svelte',
		'routes/(app)/settings/downloads/+page.svelte'
	];

	it('a new file that draws a Pause icon must be listed here, so its state source gets checked', () => {
		const drawing = files.filter((f) => f.endsWith('.svelte') && /<Pause\b/.test(read(f)));
		expect(drawing.sort()).toEqual(
			[...SURFACES.map((f) => `lib/components/${f}`), ...BRANCHED, ...NOT_THE_SONG].sort()
		);
	});

	for (const file of BRANCHED) {
		it(`${file}: Pause shows only while player.playing, otherwise Play`, () => {
			const src = read(file);
			const wired = src.match(
				/\{(?:#if|:else if) player\.playing\}\s*<Pause\b[^>]*\/>\s*\{:else\}\s*<Play\b/g
			);
			expect(wired?.length ?? 0).toBeGreaterThan(0);
			expect(wired!.length).toBe(src.match(/<Pause\b/g)!.length);
		});
	}

	it('player.playing has one writer: the isAudiblyPlaying() result in syncPlaying()', () => {
		const writes = files.flatMap((f) =>
			read(f)
				.split('\n')
				.filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && /\b(?:this|player)\.playing\s*=(?!=)/.test(l))
				.map((l) => `${f}: ${l.trim()}`)
		);
		expect(writes).toEqual([
			'lib/stores/player.svelte.ts: if (next !== this.playing) this.playing = next;'
		]);
		expect(read('lib/stores/player.svelte.ts')).toMatch(
			/const next = isAudiblyPlaying\(\{[^}]*\}\);\s*if \(next !== this\.playing\) this\.playing = next;/
		);
	});
});
