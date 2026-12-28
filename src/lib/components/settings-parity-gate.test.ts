import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// quick-261213-parity (Hector 2026-11-23 GOLD "改 UI 唔准掉功能" + 2026-12-13 "anything
// else missing? add them back"): every persisted settings field must keep a UI control
// somewhere, and every lyrics field must be reachable from the lyrics sheet / lyrics tab.
// A reform that swallows a toggle fails here instead of on Hector's phone.
const store = readFileSync('src/lib/stores/settings.svelte.ts', 'utf-8');
const fields = [...store.matchAll(/^\t(\w+) = \$state/gm)].map((m) => m[1]);

function svelteSources(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) out.push(...svelteSources(p));
		else if (name.endsWith('.svelte')) out.push(readFileSync(p, 'utf-8'));
	}
	return out;
}
const ui = svelteSources('src').join('\n');
const sheet = readFileSync('src/lib/components/LyricsSettingsSheet.svelte', 'utf-8');
const npLyrics = readFileSync('src/lib/components/NpLyrics.svelte', 'utf-8');

// Retired by Hector's own ruling, not lost: the active line pins at 50% (2026-11-23),
// so lyricsAnchor has no slider — a control would be a silent no-op.
const RETIRED = new Set(['lyricsAnchor']);

// Written through a store method, so no .svelte file names the field as `settings.<field>`. The
// control is the call to that method; the method must still write the field.
const aiStore = readFileSync('src/lib/stores/ai-engine.svelte.ts', 'utf-8');
const VIA_STORE: Record<string, { call: string; store: string }> = {
	aiEngine: { call: 'aiEngine.choose(', store: aiStore },
	aiModels: { call: 'aiEngine.chooseModel(', store: aiStore }
};
const hasControl = (f: string) => {
	const via = VIA_STORE[f];
	return via ? ui.includes(via.call) && via.store.includes(`settings.${f} =`) : ui.includes(f);
};

describe('SETTINGS-PARITY-GATE settings parity gate (no UI reform may swallow a function)', () => {
	it('every settings field has a UI control somewhere', () => {
		const missing = fields.filter((f) => !RETIRED.has(f) && !hasControl(f));
		expect(missing).toEqual([]);
	});
	it('every lyrics field is reachable from the lyrics sheet or lyrics tab', () => {
		const missing = fields
			.filter((f) => f.startsWith('lyrics') && !RETIRED.has(f))
			.filter((f) => !sheet.includes(f) && !npLyrics.includes(f));
		expect(missing).toEqual([]);
	});
});
