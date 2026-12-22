import { describe, it, expect } from 'vitest';
import { alignMeanings, geniusSearchUrl, normText, pickGeniusHit, reshapeReferents, type GeniusReferent } from './genius';

// GENIUS-MEANINGS seam (openmusic-genius-annotations): the pure half of the meaning layer.
// FAILS if a wrong song's meanings could be pinned (hit pick), if rejected/empty annotations
// leak, if the artist's verified word stops leading, or if fragments stop landing on
// OpenMusic's own lines.

const ref = (id: number, fragment: string, body = 'meaning', verified = false): GeniusReferent => ({
	id,
	fragment,
	url: null,
	annotations: [{ body, verified, votes: 0 }]
});

describe('GENIUS-MEANINGS: normText', () => {
	it('folds case, curly apostrophes, diacritics, punctuation and [section] tags', () => {
		expect(normText("[Verse 1]\nI’m Beyoncé, yeah!")).toBe('im beyonce yeah');
		expect(normText('Started from the bottom (now we here)')).toBe('started from the bottom');
	});
	it('keeps CJK letters', () => {
		expect(normText('我愛你，台北')).toBe('我愛你 台北');
	});
});

describe('GENIUS-MEANINGS: pickGeniusHit never pins another song', () => {
	const data = {
		response: {
			hits: [
				{ type: 'song', result: { id: 1, title: 'God’s Plan (Remix)', url: 'https://genius.com/x', primary_artist: { name: 'Some Cover Band' } } },
				{ type: 'song', result: { id: 2, title: "God's Plan", url: 'https://genius.com/Drake-gods-plan-lyrics', primary_artist: { name: 'Drake' } } }
			]
		}
	};
	it('picks the hit whose title AND artist match', () => {
		expect(pickGeniusHit(data, 'Drake', "God's Plan")?.id).toBe(2);
	});
	it('tolerates feat. tails and multi-artist strings', () => {
		expect(pickGeniusHit(data, 'Drake, Future', "God's Plan (feat. X)")?.id).toBe(2);
	});
	it('returns null when no hit is this song', () => {
		expect(pickGeniusHit(data, 'Kendrick Lamar', 'Not Like Us')).toBeNull();
		expect(pickGeniusHit(null, 'Drake', 'x')).toBeNull();
	});
});

describe('GENIUS-MEANINGS: reshapeReferents', () => {
	it('drops rejected/empty annotations, puts the verified (artist) one first', () => {
		const out = reshapeReferents({
			response: {
				referents: [
					{
						id: 10,
						fragment: 'line one',
						url: 'https://genius.com/10',
						annotations: [
							{ body: { plain: 'fan read' }, verified: false, votes_total: 50 },
							{ body: { plain: 'the artist explains' }, verified: true, votes_total: 3 },
							{ body: { plain: 'spam' }, state: 'rejected' },
							{ body: { plain: '   ' } }
						]
					},
					{ id: 11, fragment: 'no notes', annotations: [] },
					{ id: 0, fragment: 'bad id', annotations: [{ body: { plain: 'x' } }] }
				]
			}
		});
		expect(out).toHaveLength(1);
		expect(out[0].annotations.map((a) => a.body)).toEqual(['the artist explains', 'fan read']);
		expect(out[0].annotations[0].verified).toBe(true);
	});
});

describe('GENIUS-MEANINGS: alignMeanings pins fragments onto OpenMusic lines', () => {
	const lines = [
		"Yeah, they wishin' and wishin'",
		'And wishin and wishin',
		'They wishin on me, yuh',
		'God’s plan, God’s plan',
		'I hold back, sometimes I won’t',
		'God’s plan, God’s plan',
		'Outro'
	];
	it('single-line and multi-line fragments land on their lines', () => {
		const a = alignMeanings(lines, [ref(1, 'They wishin’ on me, yuh'), ref(2, "I hold back, sometimes I won't\nGod's plan, God's plan")]);
		expect(a.byLine.get(2)).toEqual([1]);
		expect(a.spans.get(2)).toEqual([4, 5]);
		expect(a.unplaced).toEqual([]);
	});
	it('a chorus annotated twice maps to successive occurrences', () => {
		const a = alignMeanings(lines, [ref(1, "God's plan, God's plan"), ref(2, "God's plan, God's plan")]);
		expect(a.byLine.get(3)).toEqual([1]);
		expect(a.byLine.get(5)).toEqual([2]);
	});
	it('an unmatched fragment is kept as unplaced, never dropped', () => {
		const a = alignMeanings(lines, [ref(9, 'A line OpenMusic does not have')]);
		expect(a.unplaced).toEqual([9]);
		expect(a.byLine.size).toBe(0);
	});
});

describe('GENIUS-MEANINGS: geniusSearchUrl', () => {
	it('is the always-safe deep link', () => {
		expect(geniusSearchUrl('Pink Guy', 'Hang Yourself')).toBe('https://genius.com/search?q=Pink%20Guy%20Hang%20Yourself');
	});
});
