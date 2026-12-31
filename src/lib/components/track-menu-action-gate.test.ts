import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { MENU_ACTION_GATE, MENU_STATES, silentCells } from './track-menu-action-gate';
import { MENU_ACTIONS } from '$lib/services/track-menu-order';
import { warmModuleGraph } from '$lib/testing/warm-imports';

// Tests here import after vi.resetModules(); transform that graph once, outside the 5 s test budget.
warmModuleGraph(() => import('$lib/stores/overlays.svelte'));

// quick-261201-sharegate — MENU-GATE: the automated TrackMenu action gate (Hector 2026-11-23:
// "fix and gate with code on all menu function automatically"). Registered in package.json
// `test:gate`, so it runs on every deploy (pnpm deploy + the web-deploy workflow) and in the
// full suite.
//
// No jsdom in this project, so the gate reads TrackMenu.svelte as source (the track-menu-ssr /
// lyrics-function-parity technique) and checks every registered action against the iron rule:
//   1. registry ⇔ catalog ⇔ cell table ⇔ EDIT_META — an unregistered new action is red;
//   2. every cell <button>, in EVERY branch (downloading / downloaded / idle / device …), has an
//      onclick and is never `disabled` (a disabled cell swallows the tap: the downloading bug);
//   3. every handler a cell can reach has feedback, and no early `return` in it is silent;
//   4. a handler that closes the menu and opens a global sheet hands the overlay slot over with
//      overlays.replace() BEFORE closing (the Share bug: close-then-open lets the menu's
//      history.back() traversal kill the new sheet);
//   5. the matrix (action × streaming/downloading/downloaded/unresolved/offline) has no empty cell.
// Each check was mutation-tested against the pre-fix source (see the todo's result note).

const raw = readFileSync('src/lib/components/TrackMenu.svelte', 'utf-8');
// Comments are decision records full of old code ("used to be a silent return", "<button>") —
// the gate judges code only. Strip markup comments and whole-line / trailing `//` comments
// (never inside a string: TrackMenu has no `//` inside quotes on a code line — URLs live in services).
const src = raw
	.replace(/<!--[\s\S]*?-->/g, '')
	.split('\n')
	.map((l) => (/^\s*\/\//.test(l) ? '' : l.replace(/\s\/\/ .*$/, '')))
	.join('\n');

/** The body of `function name(...) { … }` (brace-matched), or null. */
function fnBody(name: string): string | null {
	const m = new RegExp(`(?:async )?function ${name}\\(`).exec(src);
	if (!m) return null;
	let i = src.indexOf('{', src.indexOf(')', m.index));
	const start = i;
	let depth = 0;
	for (; i < src.length; i++) {
		if (src[i] === '{') depth++;
		else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
	}
	return null;
}

/** The markup of `{#snippet cellX(tr: Track)} … {/snippet}`. */
function cellSnippet(id: string): string {
	const name = 'cell' + id[0].toUpperCase() + id.slice(1);
	const m = new RegExp(`\\{#snippet ${name}\\(tr: Track\\)\\}([\\s\\S]*?)\\{/snippet\\}`).exec(src);
	if (!m) throw new Error(`no {#snippet ${name}} in TrackMenu.svelte`);
	return m[1];
}

/** Every opening <button …> tag in a chunk of markup (attributes may contain `>` inside {…}). */
function buttonTags(markup: string): string[] {
	const out: string[] = [];
	let at = 0;
	while ((at = markup.indexOf('<button', at)) >= 0) {
		let depth = 0;
		let i = at;
		for (; i < markup.length; i++) {
			const c = markup[i];
			if (c === '{') depth++;
			else if (c === '}') depth--;
			else if (c === '>' && depth === 0) break;
		}
		out.push(markup.slice(at, i + 1));
		at = i;
	}
	return out;
}

// Observable feedback a handler may produce.
const FEEDBACK =
	/toast\.show|(?<![\w.])close\(\)|notReadyTap\(\)|downloadBusyTap\(\)|navigateAway|requestNpTab|promoShare\.open|downloadSheets\.open|[A-Za-z]+Open = true|editing = true|gated\(|doRemix\(|doDetail\(|detailTrack = |player\.|library\.(toggleLike|removeDownload|addToQueue)/;
// Early returns that are NOT dead taps: the menu only renders with a track (`{#if open && track}`),
// and a superseded async run means a newer tap already owns the feedback.
const IMPOSSIBLE_OR_SUPERSEDED = /if \(!track\) return;|if \(!track\?\.uid\) return;|[gG]en !==|\.aborted|return void run\(/;

describe('MENU-GATE registry is complete (quick-261201-sharegate)', () => {
	it('every action in the catalog has a gate entry (a new action without one is red)', () => {
		// The registry is keyed by MenuActionId (compile-time completeness); the shipping catalog
		// may leave some ids out (viewComments / viewRelated are commented out of the default
		// order) but can never contain one the gate does not know.
		for (const id of MENU_ACTIONS) expect(MENU_ACTION_GATE, `no gate entry for ${id}`).toHaveProperty(id);
	});

	it('registry ids == the live grid cell table in TrackMenu.svelte', () => {
		const table = /\{@const cellSnippets = \{([^}]*)\}\}/.exec(src);
		expect(table).not.toBeNull();
		const ids = table![1].split(',').map((p) => p.split(':')[0].trim()).filter(Boolean);
		expect(ids.sort()).toEqual(Object.keys(MENU_ACTION_GATE).sort());
	});

	it('registry ids == EDIT_META (the customize grid)', () => {
		const meta = /const EDIT_META[^=]*= \{([\s\S]*?)\n\t\};/.exec(src);
		expect(meta).not.toBeNull();
		const ids = [...meta![1].matchAll(/^\t\t(\w+): \{/gm)].map((m) => m[1]);
		expect(ids.sort()).toEqual(Object.keys(MENU_ACTION_GATE).sort());
	});

	it('the matrix covers every state for every action, and no cell is silent', () => {
		expect(MENU_STATES).toEqual(['streaming', 'downloading', 'downloaded', 'unresolved', 'offline']);
		expect(silentCells(MENU_ACTION_GATE)).toEqual([]);
	});

	it('silentCells catches an empty matrix cell (the gate itself can fail)', () => {
		const broken = { share: { handlers: ['doShare'], states: { ...MENU_ACTION_GATE.share.states, downloading: [] } } };
		expect(silentCells(broken)).toEqual(['share@downloading']);
	});
});

describe('MENU-GATE every cell answers a tap, in every branch (quick-261201-sharegate)', () => {
	for (const id of Object.keys(MENU_ACTION_GATE)) {
		it(`${id}: every <button> has an onclick and none is \`disabled\``, () => {
			const tags = buttonTags(cellSnippet(id));
			expect(tags.length).toBeGreaterThan(0);
			for (const tag of tags) {
				expect(tag, `dead cell in ${id}: ${tag.slice(0, 140)}`).toMatch(/\sonclick=/);
				expect(tag, `disabled cell in ${id} swallows the tap: ${tag.slice(0, 140)}`).not.toMatch(/(?<![-\w])disabled(?=[\s>={])/);
			}
		});
	}

	it('the DOWNLOADING face answers (the 2026-11-23 state the manual audit never covered)', () => {
		const dl = cellSnippet('download');
		const busy = /\{:else if downloads\.isBusy\(tr\)\}([\s\S]*?)\{:else if/.exec(dl);
		expect(busy).not.toBeNull();
		expect(busy![1]).toMatch(/onclick=\{downloadBusyTap\}/);
	});
});

describe('MENU-GATE every reachable handler gives feedback (quick-261201-sharegate)', () => {
	for (const [id, g] of Object.entries(MENU_ACTION_GATE)) {
		for (const h of g.handlers) {
			if (h === 'inline') continue;
			it(`${id} → ${h}: exists, is wired, has feedback, no silent early return`, () => {
				const body = fnBody(h);
				expect(body, `handler ${h} missing from TrackMenu.svelte`).not.toBeNull();
				// Wired: called from the cell itself, or from another handler of the same action.
				const reachers = [cellSnippet(id), ...g.handlers.filter((o) => o !== h && o !== 'inline').map((o) => fnBody(o) ?? '')];
				expect(reachers.some((r) => new RegExp(`\\b${h}\\b`).test(r)), `${h} is not reachable from the ${id} cell`).toBe(true);
				expect(body!, `${h} has no observable feedback`).toMatch(FEEDBACK);
				const lines = body!.split('\n');
				lines.forEach((line, i) => {
					if (!/\breturn\b/.test(line)) return;
					if (IMPOSSIBLE_OR_SUPERSEDED.test(line) || FEEDBACK.test(line)) return;
					const prev = lines.slice(0, i).reverse().find((l) => l.trim() !== '' && !l.trim().startsWith('//')) ?? '';
					expect(FEEDBACK.test(prev), `silent return in ${h}: \`${line.trim()}\``).toBe(true);
				});
			});
		}
	}
});

describe('MENU-GATE menu → global sheet handoffs never race (quick-261201-sharegate)', () => {
	// A tap that closes the menu and opens a sheet mounted elsewhere (PromoShareSheet,
	// SleepTimerSheet) must hand the menu's overlay slot over BEFORE closing — see
	// overlays.replace() and quick-261119-sleepfix. Otherwise the menu's dismiss() history.back()
	// lands after the sheet's pushState and the popstate reconcile closes the new sheet.
	const OPENS_GLOBAL_SHEET = /promoShare\.open\(|sleepTimer\.sheetOpen = true/;
	const sites: [string, string][] = [];
	for (const [id, g] of Object.entries(MENU_ACTION_GATE)) {
		sites.push([`${id} cell markup`, cellSnippet(id)]);
		for (const h of g.handlers) if (h !== 'inline') sites.push([h, fnBody(h) ?? '']);
	}
	it('there is at least one such handoff (Share, Sleep timer) — the check is live', () => {
		expect(sites.filter(([, s]) => OPENS_GLOBAL_SHEET.test(s)).length).toBeGreaterThanOrEqual(2);
	});
	for (const [where, text] of sites) {
		if (!OPENS_GLOBAL_SHEET.test(text)) continue;
		it(`${where}: overlays.replace('trackmenu-menu', …) precedes close()`, () => {
			const r = text.indexOf("overlays.replace('trackmenu-menu'");
			expect(r, `${where} closes the menu then opens a global sheet without a handoff`).toBeGreaterThanOrEqual(0);
			const c = text.search(/(?<![\w.])(?:on)?close\(\)/);
			expect(c).toBeGreaterThan(r);
		});
	}

	it('Share: no bare onclose() before the sheet opens (the exact pre-fix shape)', () => {
		expect(fnBody('doShare')!).not.toMatch(/onclose\(\)/);
	});
});

// The mechanism, end to end through the real overlays store (stubbed history): the pre-fix
// Share sequence loses the sheet; the handoff keeps it.
describe('MENU-GATE Share sheet survives the menu closing (quick-261201-sharegate)', () => {
	const back = vi.fn();
	const pushState = vi.fn();
	const replaceState = vi.fn();
	beforeEach(() => {
		vi.resetModules();
		back.mockClear();
		pushState.mockClear();
		vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
		vi.stubGlobal('location', { href: 'https://openmusic.lol/', origin: 'https://openmusic.lol' });
		vi.stubGlobal('history', { back, pushState, replaceState, state: null as unknown });
	});
	afterEach(() => vi.unstubAllGlobals());
	vi.setConfig({ testTimeout: 30000 });

	async function setup() {
		const { overlays } = await import('$lib/stores/overlays.svelte');
		const teardown = overlays.init();
		const onpop = vi.mocked(window.addEventListener).mock.calls.find((c) => (c[0] as string) === 'popstate')![1] as () => void;
		overlays.open('trackmenu-menu', () => {}); // gsdSeq 1
		(history as { state: unknown }).state = { gsdSeq: 1 };
		return { overlays, teardown, onpop };
	}

	it('pre-fix (close, then open): the queued back() lands on the menu entry and kills the sheet', async () => {
		const { overlays, teardown, onpop } = await setup();
		const closeSheet = vi.fn();
		overlays.dismiss('trackmenu-menu'); // onclose() → menu $effect cleanup → history.back()
		overlays.open('promo-share-sheet', closeSheet); // sheet $effect → pushState wins the race
		(history as { state: unknown }).state = { gsdSeq: 1 };
		onpop();
		expect(closeSheet).toHaveBeenCalledTimes(1); // "click share did nothing"
		teardown();
	});

	it("fixed (doShare's replace → close → open): no back(), the sheet stays open", async () => {
		const { overlays, teardown } = await setup();
		const closeSheet = vi.fn();
		overlays.replace('trackmenu-menu', 'promo-share-sheet', closeSheet);
		overlays.dismiss('trackmenu-menu'); // the menu cleanup — now a no-op
		overlays.open('promo-share-sheet', closeSheet); // idempotent on the handed-over slot
		expect(back).not.toHaveBeenCalled();
		expect(closeSheet).not.toHaveBeenCalled();
		expect(overlays.depth).toBe(1);
		teardown();
	});
});
