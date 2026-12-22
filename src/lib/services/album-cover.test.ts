import { describe, expect, it } from 'vitest';
import { pickSharedAlbumCover } from './album-cover';
const base = { albumName: 'Greatest', albumArtist: 'Jay Chou' };
describe('ALBCOVER-GATE first cover up wins for the whole album', () => {
	it('enrichment miss + one track cover known ⇒ that cover is shared', () => {
		expect(pickSharedAlbumCover({ ...base, enrichmentCover: null, candidates: [
			{ cover: null, artist: 'Jay Chou' },
			{ cover: 'https://img/track.jpg', artist: 'Jay Chou', album: 'Greatest' }
		]})).toBe('https://img/track.jpg');
	});
	it('enrichment arriving later upgrades in one swap', () => {
		expect(pickSharedAlbumCover({ ...base, enrichmentCover: 'https://img/official.jpg', candidates: [
			{ cover: 'https://img/track.jpg', artist: 'Jay Chou' }
		]})).toBe('https://img/official.jpg');
	});
	it('wrong-identity candidate is rejected, not worn', () => {
		expect(pickSharedAlbumCover({ ...base, candidates: [
			{ cover: 'https://img/wrong.jpg', artist: 'Someone Else', album: 'Other' }
		]})).toBeNull();
	});
	it('pinned cover outranks enrichment', () => {
		expect(pickSharedAlbumCover({ ...base, enrichmentCover: 'https://img/official.jpg', candidates: [
			{ cover: 'https://img/pin.jpg', artist: 'Jay Chou', pinned: true }
		]})).toBe('https://img/pin.jpg');
	});
});
