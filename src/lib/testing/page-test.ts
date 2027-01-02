// Shared by the tests that mount a real page (*.dom.test.ts).
import { flushSync } from 'svelte';
import { vi } from 'vitest';
import type { Track } from '$lib/sources/types';

/** A song as a source lists it: no details, no audio url yet. */
export const song = (uid: string, title: string, artist = 'Adele') =>
	({ uid, source: uid.split(':')[0], songid: uid.split(':')[1], title, artist, album: '', cover: null, audioUrl: null, lrc: null, lrcUrl: null, detailsLoaded: false, quality: null, qualityLabel: null, keyword: '', displayIndex: 1 }) as Track;

/** Let pending promises, timers and effects run. */
export const settle = async () => {
	for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
	flushSync();
};

/** The `$app/navigation` of a page that goes nowhere, for vi.mock. */
export const navigation = () => ({ goto: vi.fn(), replaceState: vi.fn(), pushState: vi.fn(), afterNavigate: vi.fn(), beforeNavigate: vi.fn() });

/** What happy-dom lacks: an answer to every fetch, and Element.animate. Call in beforeEach. */
export function stubPage() {
	vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
	vi.spyOn(Element.prototype, 'animate').mockImplementation(() => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation);
}
