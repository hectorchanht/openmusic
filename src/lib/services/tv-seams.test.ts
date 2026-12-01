// dawn-tv-big-screen — the seams between the TV shells and the 10-foot page. Each check fails
// if one side changes without the other: the Android shell's UA tag must still be a TV UA to
// the web app, the leanback launcher entry must still exist, the app shell must still send a
// TV to /tv, and /tv must still be keyboard-navigable (data-tv-focus) and play through the
// shared player rather than a fork.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isTvUserAgent } from './tv-nav';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

function findFile(dir: string, name: string): string | null {
	for (const entry of readdirSync(dir)) {
		const p = join(dir, entry);
		if (statSync(p).isDirectory()) {
			const hit = findFile(p, name);
			if (hit) return hit;
		} else if (entry === name) return p;
	}
	return null;
}

describe('TV seams (dawn-tv-big-screen)', () => {
	it('the Android TV shell tags its WebView with a UA the web app treats as a TV', () => {
		const main = findFile(join(ROOT, 'android/app/src/main/java'), 'MainActivity.java');
		expect(main).not.toBeNull();
		const src = readFileSync(main as string, 'utf8');
		const tag = /" (OpenMusicTV)"/.exec(src)?.[1];
		expect(tag).toBe('OpenMusicTV');
		expect(src).toContain('UI_MODE_TYPE_TELEVISION');
		expect(isTvUserAgent(`Mozilla/5.0 (Linux; Android 12; Chromecast) Chrome/120 Safari/537.36 ${tag}`)).toBe(true);
	});

	it('the APK is listed in the Android TV launcher and installs without touch or mic', () => {
		const m = read('android/app/src/main/AndroidManifest.xml');
		expect(m).toContain('android.intent.category.LEANBACK_LAUNCHER');
		expect(m).toMatch(/android:banner="@drawable\/tv_banner"/);
		expect(read('android/app/src/main/res/drawable/tv_banner.xml')).toContain('<layer-list');
		expect(m).toMatch(/android\.hardware\.touchscreen"\s+android:required="false"/);
		expect(m).toMatch(/android\.hardware\.microphone"\s+android:required="false"/);
	});

	it('the app shell sends a TV landing on / to /tv', () => {
		const shell = read('src/routes/(app)/+layout.svelte');
		expect(shell).toContain('shouldEnterTv(');
		expect(shell).toMatch(/goto\('\/tv'/);
	});

	it('/tv is D-pad navigable and plays through the shared player', () => {
		const page = read('src/routes/tv/+page.svelte');
		expect(page).toContain('data-tv-focus');
		expect(page).toContain('keyToAction(');
		expect(page).toContain('pickNext(');
		expect(page).toMatch(/from '\$lib\/stores\/player\.svelte'/);
		// /tv lives outside the (app) group (no phone chrome) but under the root layout's <audio>.
		expect(read('src/routes/+layout.svelte')).toContain('player.attach(audioEl)');
	});
});
