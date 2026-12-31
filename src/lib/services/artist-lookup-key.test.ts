// quick-261122-artisthyphen / ART-HYPHEN-01 — pins the /artist/{name} lookup-key choice for both a
// spaced artist shared as hyphens ("Post Malone" → /artist/Post-Malone) and a genuinely hyphenated
// one ("Jay-Z"). The names come from the artist's own Wikidata entry.
import { describe, expect, it } from 'vitest';
import {
	artistLookupCandidates,
	resolveArtistLookupKey
} from './artist-lookup-key';

/** The names Wikidata gives for these Deezer profiles, 2026-12-31. */
const LIVE: Record<string, string> = { 'Post-Malone': 'Post Malone', 'Jay-Z': 'Jay-Z' };
const fake = async (n: string) => LIVE[n] ?? null;

describe('artistLookupCandidates', () => {
	it('is unambiguous with no hyphen', () => {
		expect(artistLookupCandidates('周杰倫')).toBeNull();
		expect(artistLookupCandidates('Adele')).toBeNull();
	});
	it('is unambiguous when the param already has whitespace (in-app nav form)', () => {
		expect(artistLookupCandidates('Jay-Z feat. Someone')).toBeNull();
		expect(artistLookupCandidates('Post Malone')).toBeNull();
	});
	it('is unambiguous for the bare empty token', () => {
		expect(artistLookupCandidates('-')).toBeNull();
	});
	it('offers raw + decoded for a hyphen-only param', () => {
		expect(artistLookupCandidates('Post-Malone')).toEqual({ raw: 'Post-Malone', decoded: 'Post Malone' });
	});
});

describe('resolveArtistLookupKey (ART-HYPHEN-01)', () => {
	it('spaced artist shared as hyphens resolves against the DECODED name', async () => {
		expect(await resolveArtistLookupKey('Post-Malone', fake)).toBe('Post Malone');
	});
	it('genuinely hyphenated artist keeps its hyphen ', async () => {
		expect(await resolveArtistLookupKey('Jay-Z', fake)).toBe('Jay-Z');
	});
	it('in-app spaced name passes through untouched with no probe', async () => {
		let calls = 0;
		const spy = async () => (calls++, 'x');
		expect(await resolveArtistLookupKey('Post Malone', spy)).toBe('Post Malone');
		expect(calls).toBe(0);
	});
	it('both unknown → raw literal (legacy behaviour)', async () => {
		expect(await resolveArtistLookupKey('Some-Indie-Band', async () => null)).toBe('Some-Indie-Band');
	});
	it('probe failure never throws and keeps raw', async () => {
		expect(
			await resolveArtistLookupKey('Post-Malone', async () => {
				throw new Error('net');
			})
		).toBe('Post-Malone');
	});
	it('a different artist name never replaces the raw literal', async () => {
		expect(await resolveArtistLookupKey('A-B', async () => 'A B C')).toBe('A-B');
	});
});
