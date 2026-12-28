// PAGE-CHROME-GATE (design-lint T2 / conv-409, openmusic-check-debt-2026-12-28): pages share one chrome
// source. A route page that writes its own <header>/<footer> is a private copy; the shared ones are
// PageHeader, PackHero, HomeHeader, HomeFooter and TvShell. Also covers routes too deep for design-lint.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROUTES = join(__dirname, '../../routes');
const pages = readdirSync(ROUTES, { recursive: true, encoding: 'utf8' }).filter((p) => p.endsWith('+page.svelte'));

describe('PAGE-CHROME-GATE', () => {
	it('no route page hand-rolls a <header> or <footer>', () => {
		expect(pages.length).toBeGreaterThan(30);
		expect(pages.filter((p) => /<(header|footer)\b/.test(readFileSync(join(ROUTES, p), 'utf8')))).toEqual([]);
	});
});
