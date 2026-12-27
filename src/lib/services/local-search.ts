// quick-261213-localsearch (Hector 2026-12-13): liked / downloaded songs must show in
// search WITHOUT internet and ASAP — before any network source answers. Pure matcher
// over the on-device library lists: synchronous, no fetch, works offline. Downloaded
// copy wins dedupe (it is the one that actually plays offline).
import type { Track } from '$lib/sources/types';
import { foldScript } from '$lib/services/zh-convert';

// conv-668: script-folded, so a song saved as 搁浅 is found by typing 擱淺 and the reverse.
const norm = (s: string): string =>
	foldScript(s)
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();

export function localSongKey(t: Track): string {
	return `${norm(t.artist ?? '')}|${norm(t.title ?? '')}`;
}

function score(t: Track, qNorm: string, tokens: string[]): number {
	const title = norm(t.title ?? '');
	const artist = norm(t.artist ?? '');
	const album = norm(t.album ?? '');
	const hay = `${title} ${artist} ${album}`;
	if (!tokens.every((tok) => hay.includes(tok))) return -1;
	let s = 0;
	if (title === qNorm) s += 100;
	else if (title.startsWith(qNorm)) s += 60;
	else if (title.includes(qNorm)) s += 40;
	if (artist === qNorm) s += 50;
	else if (artist.startsWith(qNorm)) s += 30;
	else if (artist.includes(qNorm)) s += 20;
	if (album.includes(qNorm)) s += 10;
	return s;
}

export function searchLocalLibrary(
	liked: readonly Track[],
	downloads: readonly Track[],
	query: string,
	cap = 20
): Track[] {
	const qNorm = norm(query);
	if (!qNorm) return [];
	const tokens = qNorm.split(' ').filter(Boolean);
	const byKey = new Map<string, { t: Track; s: number; dl: boolean }>();
	const consider = (t: Track, dl: boolean) => {
		const s = score(t, qNorm, tokens);
		if (s < 0) return;
		const key = localSongKey(t);
		const prev = byKey.get(key);
		if (!prev || (dl && !prev.dl) || s > prev.s) byKey.set(key, { t, s, dl });
	};
	for (const t of downloads) consider(t, true);
	for (const t of liked) consider(t, false);
	return [...byKey.values()]
		.sort((a, b) => b.s - a.s || Number(b.dl) - Number(a.dl))
		.slice(0, cap)
		.map((x) => x.t);
}
