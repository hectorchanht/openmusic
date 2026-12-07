// Seam test (quick-261207-pseudolaunch): the SQL file the launch script applies
// to the live openmusic-analytics D1 must be EXACTLY the module's DDL + indexes.
// If someone edits PSEUDO_EVENTS_DDL without regenerating the .sql (or the
// reverse), production would get a different schema than the one the tests
// prove has no IP / account / UA column — this fails first.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PSEUDO_EVENTS_DDL, PSEUDO_EVENTS_INDEXES } from './pseudo-events';

const SQL_PATH = 'scripts/pseudo-analytics/pseudo-events.sql';

function statements(sql: string): string[] {
	return sql
		.split('\n')
		.filter((l) => !l.trim().startsWith('--'))
		.join('\n')
		.split(';')
		.map((s) => s.replace(/\s+/g, ' ').trim())
		.filter(Boolean);
}

describe('pseudo-events.sql == PSEUDO_EVENTS_DDL + PSEUDO_EVENTS_INDEXES', () => {
	it('applies exactly the module schema, in order, and nothing else', () => {
		const file = statements(readFileSync(SQL_PATH, 'utf8'));
		const mod = [PSEUDO_EVENTS_DDL, ...PSEUDO_EVENTS_INDEXES].map((s) =>
			s.replace(/\s+/g, ' ').trim()
		);
		expect(file).toEqual(mod);
	});

	it('is idempotent and never drops or alters anything', () => {
		const file = statements(readFileSync(SQL_PATH, 'utf8'));
		for (const s of file) expect(s).toMatch(/^CREATE (TABLE|INDEX) IF NOT EXISTS /);
		expect(readFileSync(SQL_PATH, 'utf8')).not.toMatch(/\b(DROP|ALTER|DELETE|UPDATE|INSERT)\b/i);
	});

	it('never touches play_events or metric_counters (pre-doctrine data stays untouched)', () => {
		expect(readFileSync(SQL_PATH, 'utf8')).not.toMatch(/play_events|metric_counters/);
	});
});
