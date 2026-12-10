import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
	normalizeIsrc,
	normalizeIsrcList,
	applyIsrcClaim,
	emptyIsrcState,
	linkRecordings,
	primaryIsrc,
	RECORD_SUBJECT
} from './isrc';
import {
	recordTrackVariant,
	recordTrackIsrc,
	pinTrackVariant,
	getTrackRecord,
	trackIdentityOf,
	variantIsrcs,
	defaultVariantOf,
	collapseToCanonicalRows,
	findRecordKeyByIsrc,
	trackRecordKey
} from './track-record';

// quick-261130-isrc — ISRC EVERYWHERE (Hector 2026-11-21). The five failing-if-broken pins the
// board item requires: match, conflict, sibling, no-ISRC fallback (+ pin canonises), fabrication
// guard. Each one fails if its locked rule regresses.

class MemStorage {
	private m = new Map<string, string>();
	getItem(k: string): string | null {
		return this.m.has(k) ? (this.m.get(k) as string) : null;
	}
	setItem(k: string, v: string): void {
		this.m.set(k, String(v));
	}
	removeItem(k: string): void {
		this.m.delete(k);
	}
	clear(): void {
		this.m.clear();
	}
}

beforeEach(() => {
	(globalThis as { localStorage?: unknown }).localStorage = new MemStorage();
});

describe('normalizeIsrc — the single entry point', () => {
	it('canonicalises provider spacing/case and drops anything not ISRC-shaped', () => {
		expect(normalizeIsrc('FR 9W1 19 1551 5')).toBe('FR9W11915515');
		expect(normalizeIsrc('gbahs1600463')).toBe('GBAHS1600463');
		expect(normalizeIsrc('GB-AHS-16-00463')).toBe('GBAHS1600463');
		for (const bad of ['', 'GBAHS160046', 'GBAHS16004633', '12AHS1600463', 'not an isrc', null, undefined, 42, {}])
			expect(normalizeIsrc(bad)).toBeNull();
		expect(normalizeIsrcList(['TWY332300012', 'twy332300012', 'junk'])).toEqual(['TWY332300012']);
	});
});

describe('fixture 1 — ISRC match: two providers, one ISRC → one recording, linked', () => {
	it('links the two instances under the shared code and keeps both claims with provenance', () => {
		recordTrackVariant('Ed Sheeran', 'Shape of You', { uid: 'audius:1', source: 'audius', title: 'Shape of You', isrc: 'GB AHS 16 00463' });
		recordTrackVariant('Ed Sheeran', 'Shape of You', { uid: 'kuwo:9', source: 'kuwo', title: 'Shape of You' });
		recordTrackIsrc('Ed Sheeran', 'Shape of You', { isrcs: 'GBAHS1600463', provider: 'deezer', uid: 'kuwo:9' });
		const rec = getTrackRecord('Ed Sheeran', 'Shape of You');
		expect(rec?.isrc?.conflicts).toEqual([]);
		const groups = linkRecordings(rec!.isrc!, ['audius:1', 'kuwo:9']);
		expect(groups).toHaveLength(1);
		expect(groups[0]).toEqual({ isrcs: ['GBAHS1600463'], uids: ['audius:1', 'kuwo:9'] });
		expect(rec!.isrc!.claims.map((c) => c.provider).sort()).toEqual(['audius', 'deezer']);
		expect(rec!.isrc!.claims.every((c) => typeof c.at === 'number' && c.at > 0)).toBe(true);
		expect(trackIdentityOf(rec)).toMatchObject({ kind: 'isrc', code: 'GBAHS1600463' });
	});

	it('same ISRC links rows even when providers spell the song differently', () => {
		recordTrackIsrc('Ed Sheeran', 'Shape of You', { isrcs: 'GBAHS1600463', provider: 'deezer' });
		const rows = collapseToCanonicalRows([
			{ artist: 'Ed Sheeran', title: 'Shape of You', uid: 'kuwo:1' },
			{ artist: 'ED SHEERAN 艾德', title: 'Shape Of You (官方版)', uid: 'audius:2', isrc: 'GBAHS1600463' }
		]);
		expect(rows.map((r) => r.uid)).toEqual(['kuwo:1']);
		expect(findRecordKeyByIsrc('gbahs1600463')).toBe(trackRecordKey('Ed Sheeran', 'Shape of You'));
	});
});

describe('fixture 2 — ISRC conflict: stored as a reconciliation event, never last-write-wins', () => {
	it('a disagreeing provider is stored as a conflict; the first claim is kept; not linked as identical', () => {
		recordTrackIsrc('Adele', 'Hello', { isrcs: 'GBBKS1500214', provider: 'deezer' });
		const rec = recordTrackIsrc('Adele', 'Hello', { isrcs: 'USSM11504321', provider: 'musicbrainz' });
		expect(primaryIsrc(rec!.isrc!)).toBe('GBBKS1500214');
		expect(rec!.isrc!.conflicts).toHaveLength(1);
		expect(rec!.isrc!.conflicts[0]).toMatchObject({
			subject: RECORD_SUBJECT,
			kept: ['GBBKS1500214'],
			keptProvider: 'deezer',
			incoming: ['USSM11504321'],
			incomingProvider: 'musicbrainz'
		});
		// the disagreeing code is NOT an accepted code: it cannot link anything to this record
		expect(findRecordKeyByIsrc('USSM11504321')).toBeNull();
		expect(trackIdentityOf(rec)?.conflicts).toBe(1);
		// a repeat of the same disagreement is not stored twice
		const again = recordTrackIsrc('Adele', 'Hello', { isrcs: 'USSM11504321', provider: 'musicbrainz' });
		expect(again!.isrc!.conflicts).toHaveLength(1);
	});

	it('on one instance: a second provider with a different code does not overwrite it', () => {
		recordTrackVariant('Adele', 'Hello', { uid: 'audius:7', source: 'audius', title: 'Hello', isrc: 'GBBKS1500214' });
		recordTrackIsrc('Adele', 'Hello', { isrcs: 'USSM11504321', provider: 'deezer', uid: 'audius:7' });
		const rec = getTrackRecord('Adele', 'Hello');
		expect(variantIsrcs(rec, 'audius:7')).toEqual(['GBBKS1500214']);
		expect(rec!.isrc!.conflicts[0]).toMatchObject({ subject: 'audius:7', incomingProvider: 'deezer' });
	});

	it('applyIsrcClaim is pure (input state unmutated)', () => {
		const s0 = applyIsrcClaim(emptyIsrcState(), { isrcs: 'GBBKS1500214', provider: 'a', subject: 'x', at: 1 });
		const snap = JSON.stringify(s0);
		applyIsrcClaim(s0, { isrcs: 'USSM11504321', provider: 'b', subject: 'x', at: 2 });
		expect(JSON.stringify(s0)).toBe(snap);
	});
});

describe('fixture 3 — siblings: same work, different ISRCs → variant choices in one golden record', () => {
	it('two recordings live as separate groups inside ONE record; the row collapses to one', () => {
		recordTrackVariant('Jay Chou', 'Qing Tian', { uid: 'audius:a', source: 'audius', title: 'Qing Tian', isrc: 'TWA450312345' });
		recordTrackVariant('Jay Chou', 'Qing Tian', { uid: 'audius:b', source: 'audius', title: 'Qing Tian', isrc: 'TWA451012345' });
		const rec = getTrackRecord('Jay Chou', 'Qing Tian');
		expect(rec!.variants.map((v) => v.uid)).toEqual(['audius:a', 'audius:b']);
		expect(rec!.isrc!.conflicts).toEqual([]); // different instances ≠ conflict
		const groups = linkRecordings(rec!.isrc!, ['audius:a', 'audius:b']);
		expect(groups.map((g) => g.uids)).toEqual([['audius:a'], ['audius:b']]);
		const rows = collapseToCanonicalRows([
			{ artist: 'Jay Chou', title: 'Qing Tian', uid: 'audius:a', isrc: 'TWA450312345' },
			{ artist: 'Jay Chou', title: 'Qing Tian', uid: 'audius:b', isrc: 'TWA451012345' }
		]);
		expect(rows).toHaveLength(1);
	});

	it('survivorship: ISRC is evidence inside the rungs — pin still beats it', () => {
		recordTrackVariant('Jay Chou', 'Qing Tian', { uid: 'kuwo:1', source: 'kuwo', title: 'Qing Tian (Live)' });
		recordTrackVariant('Jay Chou', 'Qing Tian', { uid: 'audius:v', source: 'audius', title: 'Qing Tian (Live)', isrc: 'TWA450312345' });
		expect(defaultVariantOf(getTrackRecord('Jay Chou', 'Qing Tian'))?.uid).toBe('audius:v');
		pinTrackVariant('Jay Chou', 'Qing Tian', 'kuwo:1');
		expect(defaultVariantOf(getTrackRecord('Jay Chou', 'Qing Tian'))?.uid).toBe('kuwo:1');
	});
});

describe('fixture 4 — no ISRC anywhere: Dawn\'s own code, a pin canonises', () => {
	it('resolves on existing signals, identity = songKey, pin becomes the reference', () => {
		recordTrackVariant('Indie Band', 'Basement Tape', { uid: 'kuwo:5', source: 'kuwo', title: 'Basement Tape' });
		recordTrackVariant('Indie Band', 'Basement Tape', { uid: 'qq:6', source: 'qq', title: 'Basement Tape' });
		const rec = getTrackRecord('Indie Band', 'Basement Tape');
		expect(trackIdentityOf(rec)).toEqual({ kind: 'dawn', code: trackRecordKey('Indie Band', 'Basement Tape'), reference: null, conflicts: 0 });
		const rows = collapseToCanonicalRows([
			{ artist: 'Indie Band', title: 'Basement Tape', uid: 'kuwo:5' },
			{ artist: 'indie band', title: 'Basement Tape', uid: 'qq:6' }
		]);
		expect(rows).toHaveLength(1);
		pinTrackVariant('Indie Band', 'Basement Tape', 'qq:6');
		expect(trackIdentityOf(getTrackRecord('Indie Band', 'Basement Tape'))).toMatchObject({ kind: 'dawn', reference: 'qq:6' });
	});
});

describe('fixture 5 — fabrication guard', () => {
	it('a value that is not provider-shaped ISRC writes nothing at all', () => {
		for (const junk of ['', 'unknown', 'N/A', 'Shape of You', '000000000000', null, undefined, 123456789012])
			expect(recordTrackIsrc('Nobody', 'Nothing', { isrcs: junk, provider: 'deezer' })).toBeNull();
		expect(getTrackRecord('Nobody', 'Nothing')).toBeNull();
		recordTrackVariant('Nobody', 'Nothing', { uid: 'kuwo:1', source: 'kuwo', title: 'Nothing', isrc: 'garbage' });
		expect(getTrackRecord('Nobody', 'Nothing')!.isrc!.claims).toEqual([]);
	});

	it('only the provider seams construct ISRC claims (static scan of src/)', () => {
		// Every non-test file that WRITES an ISRC must route it through normalizeIsrc /
		// applyIsrcClaim. A new writer outside this allowlist fails here until reviewed.
		const ALLOWED = new Set([
			'lib/services/isrc.ts',
			'lib/services/track-record.ts',
			'lib/services/track-resolve.ts',
			'lib/services/artist-names.ts',
			'lib/services/deezer.ts',
			'lib/proxy/deezer-cover.ts',
			'lib/sources/audius.ts',
			'lib/stores/records.svelte.ts',
			'routes/api/musicbrainz/recording-artists/+server.ts'
		]);
		const root = join(__dirname, '..', '..');
		const writers: string[] = [];
		const walk = (dir: string) => {
			for (const n of readdirSync(dir)) {
				const p = join(dir, n);
				if (statSync(p).isDirectory()) walk(p);
				else if (/\.(ts|svelte)$/.test(n) && !/\.test\.ts$/.test(n)) {
					const src = readFileSync(p, 'utf8');
					if (/\.isrc\s*=(?!=)|isrcs?\s*:\s*['"`][A-Z]{2}/.test(src) || /recordTrackIsrc\(|applyIsrcClaim\(/.test(src))
						writers.push(p.slice(root.length + 1));
				}
			}
		};
		walk(root);
		expect(writers.filter((w) => !ALLOWED.has(w))).toEqual([]);
	});
});
