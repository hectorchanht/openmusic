// conv-523 RETAG-META-GATE — the pure rule behind the retag queue's gate.
import { describe, expect, it } from 'vitest';
import { gateRetagEntries, metadataSourceOf } from './retag-gate';

describe('RETAG-META-GATE: metadataSourceOf', () => {
	it('a catalog download with title + artist has a catalog source', () => {
		expect(metadataSourceOf({ uid: 'kuwo:1', title: '青花瓷', artist: '周杰倫' })).toBe('catalog');
	});
	it('an imported file with its own title + artist has a device-tags source', () => {
		expect(metadataSourceOf({ uid: 'device:1', title: 'Hello', artist: 'Adele' })).toBe('device-tags');
	});
	it('no artist, no title, or a blank is NO source — never guessed', () => {
		expect(metadataSourceOf({ uid: 'device:1', title: 'Track 03', artist: '' })).toBeNull();
		expect(metadataSourceOf({ uid: 'kuwo:1', title: 'x', artist: '  ' })).toBeNull();
		expect(metadataSourceOf({ uid: 'kuwo:1', title: '', artist: 'A' })).toBeNull();
		expect(metadataSourceOf({ uid: '', title: 'x', artist: 'y' })).toBeNull();
		expect(metadataSourceOf(null)).toBeNull();
	});
	it('a non-song stem (voice note) is no source even with an artist', () => {
		expect(metadataSourceOf({ uid: 'device:1', title: 'PTT-20261006-WA0001', artist: 'WhatsApp' })).toBeNull();
	});
});

describe('RETAG-META-GATE: gateRetagEntries', () => {
	it('splits a mixed batch, keeping input order', () => {
		const rows = [
			{ uid: 'kuwo:1', title: 'a', artist: 'b' },
			{ uid: 'device:2', title: 'c', artist: '' },
			{ uid: 'device:3', title: 'd', artist: 'e' }
		];
		const { eligible, noMetadata } = gateRetagEntries(rows);
		expect(eligible.map((r) => r.uid)).toEqual(['kuwo:1', 'device:3']);
		expect(noMetadata.map((r) => r.uid)).toEqual(['device:2']);
	});
});
