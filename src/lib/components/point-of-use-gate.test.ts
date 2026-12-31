import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// quick-261201-pou — POU-GATE (deploy gate, package.json `test:gate`).
// Hector GOLD 2026-11-20, ANTIDOTE BESIDE THE SNAKE: a control lives where its effect is felt,
// one tap away. ONE FUNCTION ONE PATH: once it lives there, no Settings copy survives.
// Point-of-use audit batches 1 + 2 moved / de-duplicated these rows; this file fails the deploy
// if a Settings copy comes back (two paths) or the point-of-use home loses its control (zero
// paths = a dropped function). Source technique (no jsdom in this project), same as
// lyrics-function-parity.test.ts.
const read = (p: string) => readFileSync(p, 'utf-8');
const SETTINGS_DIR = 'src/routes/(app)/settings';
const settingsPages = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? settingsPages(join(dir, e.name)) : e.name.endsWith('.svelte') ? [join(dir, e.name)] : []
	);
const allSettings = settingsPages(SETTINGS_DIR).map((p) => [p, read(p)] as const);
const sheet = read('src/lib/components/LyricsSettingsSheet.svelte');
const np = read('src/lib/components/NowPlaying.svelte');
const npEditor = read('src/lib/components/NpPreviewEditor.svelte');
const upNextSheet = read('src/lib/components/UpNextSettingsSheet.svelte');
const qualityPicker = read('src/lib/components/QualityPicker.svelte');
const trackMenu = read('src/lib/components/TrackMenu.svelte');
const downloadPicker = read('src/lib/components/DownloadPickerSheet.svelte');
const video = read('src/lib/components/VideoStage.svelte');
const search = read('src/routes/(app)/search/+page.svelte');

describe('POU-GATE — moved rows have ONE home, at the point of use (quick-261201-pou)', () => {
	it('finds the Settings pages (guards the walker itself)', () => {
		const names = allSettings.map(([p]) => p);
		expect(names.some((p) => p.endsWith('appearance/+page.svelte'))).toBe(true);
		expect(names.some((p) => p.endsWith('playback/+page.svelte'))).toBe(true);
		expect(names.some((p) => p.endsWith('data/+page.svelte'))).toBe(true);
	});

	// [field, what the point-of-use home must contain]
	const MOVED: [string, string][] = [
		// C3 lyrics text size → NP lyrics sheet
		['fontScaleLyrics', 'settings.fontScaleLyrics = Number('],
		// C5 Nowbar lyric line → NP lyrics sheet
		['nowbarLyrics', 'settings.nowbarLyrics = !settings.nowbarLyrics'],
	];
	it.each(MOVED)('POU-GATE %s: the lyrics sheet hosts it, no Settings page does', (field, inSheet) => {
		expect(sheet).toContain(inSheet);
		for (const [p, src] of allSettings) expect(src, p).not.toContain(`settings.${field}`);
		expect(npEditor).not.toContain(`settings.${field}`);
	});

	it('POU-GATE the lyrics sheet is one tap from the lyrics (NP lyrics action corner)', () => {
		expect(np).toContain('class="lyr-set"');
		expect(np).toContain('<LyricsSettingsSheet');
	});

	it('POU-GATE B11 video quality: VideoStage writes it, no Settings page does', () => {
		expect(video).toMatch(/settings\.videoQuality\s*=/);
		for (const [p, src] of allSettings) expect(src, p).not.toMatch(/settings\.videoQuality\s*=/);
	});

	it('POU-GATE F4 clear search history: the Search page clears it, no Settings page does', () => {
		expect(search).toContain('searchHistory.clear()');
		for (const [p, src] of allSettings) {
			expect(src, p).not.toContain('SEARCH_HISTORY_KEY');
			expect(src, p).not.toMatch(/searchHistory\.clear\(\)\s*[;}]/);
		}
	});

	// quick-261224-pou35, batch 3 (B6 + B7).
	it('POU-GATE B6/B7 Up Next settings: the Up Next sheet writes them, no Settings page touches them', () => {
		expect(upNextSheet).toMatch(/settings\.tapUpnext\s*=/);
		expect(upNextSheet).toMatch(/settings\.upnextPerContext\s*=/);
		for (const [p, src] of allSettings) {
			expect(src, p).not.toContain('settings.tapUpnext');
			expect(src, p).not.toContain('settings.upnextPerContext');
			expect(src, p).not.toContain('upnextModeForKey');
		}
	});

	it('POU-GATE B6/B7 the Up Next corner opens the sheet in all three Now Playing layouts', () => {
		expect(np).toContain('<UpNextSettingsSheet open={upNextSheetOpen}');
		// wide heading, two-up heading, phone tab row
		expect(np.match(/onclick=\{\(\) => \(upNextSheetOpen = true\)\}/g) ?? []).toHaveLength(3);
	});

	// quick-261224-pou35, batch 4 (B1 + B2).
	it('POU-GATE B1/B2 quality: one shared picker, one mount per field, no Settings copy', () => {
		expect(qualityPicker).toMatch(/settings\[field\]\s*=/);
		expect(read('src/lib/components/StreamQualitySheet.svelte')).toContain('<QualityPicker field="defaultQuality"');
		expect(np).toContain('<StreamQualitySheet open={qualitySheetOpen}');
		expect(downloadPicker).toContain('<QualityPicker field="downloadQuality" onpicked={onDownloadQualityPicked}');
		for (const [p, src] of allSettings) {
			expect(src, p).not.toContain('settings.defaultQuality =');
			expect(src, p).not.toContain('settings.downloadQuality =');
			expect(src, p).not.toContain('QualityPicker');
		}
	});

	it('POU-GATE B1 the quality button survives a hidden or unknown quality tag (its only home)', () => {
		const at = np.indexOf('class="quality-tag quality-btn ');
		expect(at).toBeGreaterThan(-1);
		// The nearest guard above the button is "a track is loaded", never the tag's own visibility.
		const guards = np.slice(0, at).match(/\{#if [^}]+\}|\{\/if\}/g) ?? [];
		const open: string[] = [];
		for (const g of guards) g === '{/if}' ? open.pop() : open.push(g);
		expect(open.at(-1)).toBe('{#if player.current}');
	});

	it('POU-GATE B2 a new download tier drops every measurement taken at the old one', () => {
		// The rows load again without the caller's seed, which was measured at the old tier as well.
		const fn = downloadPicker.slice(downloadPicker.indexOf('function onDownloadQualityPicked()'));
		expect(fn.slice(0, 160)).toContain('void load(job.track);');
	});

	// quick-261224-pou35, batch 5 (D1-D12 + F2).
	it('POU-GATE D Home customize: Home opens the ONE editor, and Back returns to Home', () => {
		expect(read('src/routes/(app)/+page.svelte')).toContain('<HomeHeader />');
		const home = read('src/lib/components/HomeHeader.svelte');
		expect(home).toMatch(/data-pou="home-customize"[^\n]*goto\('\/settings\/home\?from=home'\)/);
		const editor = read(`${SETTINGS_DIR}/home/+page.svelte`);
		expect(editor).toContain("goto(fromHome ? '/' : '/settings')");
		// Option (ii): the index row stays, as a pointer to the same page.
		expect(read(`${SETTINGS_DIR}/+page.svelte`)).toContain("href: '/settings/home'");
		// Every other page only links to the editor; none of them writes a home layout field.
		for (const [p, src] of allSettings) if (!p.includes('/home/')) expect(src, p).not.toMatch(/settings\.home[A-Z]\w*\s*=[^=]/);
	});

	it('POU-GATE F2 re-download missing: Library → Downloads runs and stops it, no Settings page does', () => {
		const library = read('src/routes/(app)/library/+page.svelte');
		expect(library).toContain('missingDownloads.run(missing)');
		expect(library).toContain('missingDownloads.stop()');
		for (const [p, src] of allSettings) {
			expect(src, p).not.toContain('sweepMissing');
			expect(src, p).not.toContain('missingDownloads');
			expect(src, p).not.toContain('backup.redownload');
		}
	});
});
