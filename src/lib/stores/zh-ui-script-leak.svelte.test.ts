import { describe, it, expect, vi, beforeEach } from 'vitest';
import { findScriptLeaks, formatScriptLeaks } from '@dawn-studio/zh-convert';
import { zhLockTarget } from '$lib/services/zh-ui-script';
import { warmModuleGraph, warmZhDictionaries } from '$lib/testing/warm-imports';

// Tests here import after vi.resetModules(); transform that graph once, outside the 5 s test budget.
warmModuleGraph(
	warmZhDictionaries,
	() => import('$lib/stores/names.svelte'),
	() => import('$lib/stores/settings.svelte')
);

// ZH-LEAK-GATE (zh-leak-openmusic-2026-12-13) — the data→UI seam for song / artist / album text.
//
// The live bug: https://openmusic.dawnstudio.app/ at browser locale zh-CN → `<html lang="zh-Hans">`
// with 85 Traditional-only characters in rendered names (心動一半, 擱淺, 周杰倫, 盧瀚霆, 姜濤,
// 你我怎麼兩清, 張天賦, 還在 …), because the script lock defaulted to 'zh-Hant' whatever the UI was.
//
// This drives the REAL boundary every row / now-playing / album surface calls (names.dnTitle /
// names.dnArtist / names.zhLock), with the REAL settings store left at its default, and runs the
// shared Dawn leak lint (`findScriptLeaks`, @dawn-studio/zh-convert ≥ 0.8.2) over the output at
// BOTH UI scripts. The seeded cases prove the lint actually bites on this fixture, so a pass is
// never a blind pass.
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/services/translate', () => ({ translateLinesEx: vi.fn() }));

const memStore = new Map<string, string>();
vi.stubGlobal('localStorage', {
	get length() {
		return memStore.size;
	},
	clear: () => memStore.clear(),
	getItem: (k: string) => (memStore.has(k) ? (memStore.get(k) as string) : null),
	key: (i: number) => Array.from(memStore.keys())[i] ?? null,
	removeItem: (k: string) => void memStore.delete(k),
	setItem: (k: string, v: string) => void memStore.set(k, String(v))
} satisfies Storage);

/** Upstream rows exactly as the sources ship them — mixed scripts, plus non-Chinese controls. */
const ROWS: { title: string; artist: string; album: string }[] = [
	{ title: '心動一半', artist: '盧瀚霆', album: '還在' },
	{ title: '擱淺', artist: '周杰倫', album: '七里香' },
	{ title: '你我怎麼兩清', artist: '張天賦', album: '張天賦' },
	{ title: '飛天', artist: '姜濤', album: '鏡中' },
	{ title: '晴天', artist: '周杰伦', album: '叶惠美' }, // Simplified upstream — must flip for zh-Hant
	{ title: '爱你', artist: '王心凌', album: '爱你' },
	{ title: 'Shape of You', artist: 'Ed Sheeran', album: '÷' },
	{ title: 'さくらの唄', artist: '美空ひばり', album: '歌謡曲' } // Japanese — never re-scripted
];

type Ui = 'zh-Hans' | 'zh-Hant';

/** Fresh module graph, appLang = `ui`, zhScript left at whatever `choice` says (default: untouched). */
async function boot(ui: Ui, choice?: 'auto' | 'off' | 'zh-Hant' | 'zh-Hans') {
	vi.resetModules();
	const { settings } = await import('$lib/stores/settings.svelte');
	const { names } = await import('$lib/stores/names.svelte');
	const zh = await import('$lib/services/zh-convert');
	settings.appLang = ui;
	if (choice) settings.zhScript = choice;
	const target = zhLockTarget(settings.zhScript, settings.appLang);
	if (target !== 'off') await zh.warmScript(target);
	return { settings, names };
}

function render(names: { dnTitle(t: string, a?: string): string; dnArtist(t: string): string; zhLock(t: string): string }): string {
	return ROWS.map((r) => [names.dnTitle(r.title, r.artist), names.dnArtist(r.artist), names.zhLock(r.album)].join(' · ')).join('\n');
}

beforeEach(() => memStore.clear());

describe('ZH-LEAK-GATE — song / artist / album text at the data→UI seam', () => {
	it("the default setting is 'auto' and resolves to the UI's own script", async () => {
		const { settings } = await boot('zh-Hans');
		expect(settings.zhScript).toBe('auto');
		expect(zhLockTarget('auto', 'zh-Hans')).toBe('zh-Hans');
		expect(zhLockTarget('auto', 'zh-Hant')).toBe('zh-Hant');
		expect(zhLockTarget('auto', 'en')).toBe('zh-Hant'); // non-Chinese UI: the old default target
		expect(zhLockTarget('auto', 'ja')).toBe('off'); // kanji names stay as written: 桜坂, not 櫻坂
		expect(zhLockTarget('zh-Hant', 'zh-Hans')).toBe('zh-Hant'); // an explicit pick wins
		expect(zhLockTarget('bogus', 'zh-Hans')).toBe('off'); // tampered → passthrough
	});

	for (const ui of ['zh-Hans', 'zh-Hant'] as const) {
		it(`zh-leak-lint finds 0 leaks in rendered rows at ${ui} (default setting)`, async () => {
			const { names } = await boot(ui);
			const text = render(names);
			const leaks = await findScriptLeaks(text, ui);
			expect(leaks, formatScriptLeaks(leaks, `rows@${ui}`)).toEqual([]);
		});
	}

	it('zh-Hans UI shows the reported names in Simplified', async () => {
		const { names } = await boot('zh-Hans');
		expect(names.dnArtist('周杰倫')).toBe('周杰伦');
		expect(names.dnTitle('你我怎麼兩清', '張天賦')).toBe('你我怎么两清');
		expect(names.dnTitle('さくらの唄')).toBe('さくらの唄');
	});

	it('SEEDED: the raw upstream rows DO leak at zh-Hans (the lint bites on this fixture)', async () => {
		const raw = ROWS.map((r) => [r.title, r.artist, r.album].join(' · ')).join('\n');
		expect((await findScriptLeaks(raw, 'zh-Hans')).length).toBeGreaterThan(0);
		expect((await findScriptLeaks(raw, 'zh-Hant')).length).toBeGreaterThan(0);
	});

	it('SEEDED: the pre-fix behaviour (lock pinned to zh-Hant under a zh-Hans UI) leaks', async () => {
		const { names } = await boot('zh-Hans', 'zh-Hant');
		const leaks = await findScriptLeaks(render(names), 'zh-Hans');
		expect(leaks.map((l) => l.char)).toEqual(expect.arrayContaining(['倫', '擱', '濤']));
	});
});
