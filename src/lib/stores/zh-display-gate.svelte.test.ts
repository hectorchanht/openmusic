// CJK-DISPLAY-GATE (conv-675, Dawn-App-Playbook): with the script set to Traditional, ALL Simplified
// Chinese on screen is shown in Traditional, and text in any other language is byte-identical.
//
// Two halves, because the rule fails in two ways:
//   1. the conversion: a mixed-language screen through the REAL names / lyrics / settings stores;
//   2. the wiring: a template that prints source text without passing the display lock. Every
//      .svelte template is parsed with Svelte's own compiler and each printed `x.title`, `x.artist`,
//      `x.name` … must sit inside a names.* call or be listed below with the reason it is exempt.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'svelte/compiler';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findScriptLeaks, formatScriptLeaks } from '@dawn-studio/zh-convert';
import { warmModuleGraph } from '$lib/testing/warm-imports';

warmModuleGraph(
	() => import('$lib/services/zh-convert'),
	() => import('$lib/stores/names.svelte'),
	() => import('$lib/stores/lyric-script.svelte'),
	() => import('$lib/stores/settings.svelte'),
	() => import('$lib/i18n').then((m) => m.loadAllLocales()) // 15 dictionaries, lazy chunks
);
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/services/translate', () => ({ translateLinesEx: vi.fn() }));

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', {
	get length() { return mem.size; },
	clear: () => mem.clear(),
	getItem: (k: string) => mem.get(k) ?? null,
	key: (i: number) => [...mem.keys()][i] ?? null,
	removeItem: (k: string) => void mem.delete(k),
	setItem: (k: string, v: string) => void mem.set(k, String(v))
} satisfies Storage);
beforeEach(() => mem.clear());

// ---- 1. the conversion --------------------------------------------------------------------------

/** One screen's worth of text as the sources send it. `same` = not Chinese, must not change. */
const SCREEN: { kind: 'title' | 'artist' | 'lock' | 'lyric'; text: string; same?: true }[] = [
	{ kind: 'title', text: '说了再见' },
	{ kind: 'title', text: '搁浅 (现场版)' },
	{ kind: 'artist', text: '周杰伦' },
	{ kind: 'lock', text: '叶惠美' },
	{ kind: 'lock', text: '听书 · 盗墓笔记' },
	{ kind: 'lyric', text: '天凉了 雨下了 你走了' },
	{ kind: 'title', text: "God's Plan", same: true },
	{ kind: 'artist', text: 'Beyoncé', same: true },
	{ kind: 'title', text: '東京ラブストーリー', same: true },
	{ kind: 'title', text: '学園天国のうた', same: true }, // 学 / 国 are also Simplified forms
	{ kind: 'artist', text: '宇多田ヒカル', same: true },
	{ kind: 'title', text: '봄날', same: true },
	{ kind: 'artist', text: '방탄소년단 (防弹少年团)', same: true }, // hangul line, left whole
	{ kind: 'lyric', text: '会いたくて 会いたくて', same: true },
	{ kind: 'lyric', text: 'I say goodbye', same: true }
];

async function paint(zhScript: 'zh-Hant' | 'off') {
	vi.resetModules();
	const { settings } = await import('$lib/stores/settings.svelte');
	const { names } = await import('$lib/stores/names.svelte');
	const { parseLyrics } = await import('$lib/stores/lyric-script.svelte');
	const zh = await import('$lib/services/zh-convert');
	settings.appLang = 'zh-Hant';
	settings.zhScript = zhScript;
	await zh.warmScript('zh-Hant');
	return SCREEN.map(({ kind, text }) => {
		if (kind === 'title') return names.dnTitle(text);
		if (kind === 'artist') return names.dnArtist(text);
		if (kind === 'lyric') return parseLyrics(`[00:01.00]${text}`)[0].text;
		return names.zhLock(text);
	});
}

describe('CJK-DISPLAY-GATE — a mixed-language screen set to Traditional', () => {
	it('no Simplified-only character is left on a Chinese line', async () => {
		const shown = (await paint('zh-Hant')).filter((_, i) => !SCREEN[i].same).join('\n');
		const leaks = await findScriptLeaks(shown, 'zh-Hant');
		expect(leaks, formatScriptLeaks(leaks, 'screen')).toEqual([]);
		expect(shown).toContain('說了再見');
		expect(shown).toContain('周杰倫');
	});

	it('English, Japanese and Korean are byte-identical', async () => {
		const shown = await paint('zh-Hant');
		SCREEN.forEach((s, i) => {
			if (s.same) expect(Buffer.from(shown[i]).equals(Buffer.from(s.text)), `${s.text} → ${shown[i]}`).toBe(true);
		});
	});

	it('SEEDED: the same screen with the lock off does leak (the check bites)', async () => {
		const shown = (await paint('off')).filter((_, i) => !SCREEN[i].same).join('\n');
		expect((await findScriptLeaks(shown, 'zh-Hant')).length).toBeGreaterThan(5);
	});
});

describe('CJK-DISPLAY-GATE — the app labels follow the script too', () => {
	it('a Simplified app under an explicit Traditional script reads the Traditional dictionary', async () => {
		vi.resetModules();
		const { settings } = await import('$lib/stores/settings.svelte');
		const { t, loadAllLocales } = await import('$lib/i18n');
		const dicts = await loadAllLocales();
		settings.appLang = 'zh-Hans';
		settings.zhScript = 'zh-Hant';
		expect(t('settings.appLanguage')).toBe(dicts['zh-Hant']['settings.appLanguage']);
		settings.zhScript = 'auto';
		expect(t('settings.appLanguage')).toBe(dicts['zh-Hans']['settings.appLanguage']);
		settings.appLang = 'fr';
		settings.zhScript = 'zh-Hant';
		expect(t('settings.appLanguage')).toBe(dicts.fr['settings.appLanguage']);
	});
});

// ---- 2. the wiring ------------------------------------------------------------------------------

/** Fields that carry text from a source, a user or a server. */
const FIELDS = new Set(['title', 'artist', 'album', 'name', 'narrator', 'text', 'label', 'query', 'keyword', 'msg', 'version', 'body', 'bio', 'summary', 'transcript']);
/** Attributes and component props whose value a person reads or hears. */
const READABLE = new Set(['title', 'subtitle', 'sub', 'label', 'body', 'text', 'placeholder', 'alt', 'aria-label', 'message', 'confirmLabel']);

/** `<file> <expression>` → why it may print unlocked. A stale entry fails too. */
const EXEMPT: Record<string, string> = {
	'src/lib/components/GlossaryText.svelte p.text': 'pieces of its `text` prop; callers pass t() copy or locked text',
	'src/lib/components/LyricsEditor.svelte lines[retimeCursor].text': 'editor: the text is saved, so it stays as written',
	'src/lib/components/LyricsEditor.svelte l.text': 'editor: the text is saved, so it stays as written',
	'src/lib/components/LyricsEditor.svelte c.text': 'editor: the text is saved, so it stays as written',
	'src/lib/components/LyricsSettingsSheet.svelte s.label': 'language endonym',
	'src/lib/components/NowPlaying.svelte player.current.title': 'BoostButton identity key, never printed',
	'src/routes/(app)/charts/boost/+page.svelte r.title': 'BoostButton identity key, never printed',
	'src/lib/components/NpGame.svelte strip.text': 'lines come from parseLyrics, already locked',
	'src/lib/components/AiEnginePicker.svelte j.label': 't() copy',
	'src/lib/components/AiEnginePicker.svelte picked.label': 'AI engine brand name, a constant in ai-engines.ts',
	'src/lib/components/NpLyrics.svelte c.text': 'lines come from parseLyrics, already locked',
	'src/lib/components/NpLyrics.svelte l.text': 'lines come from parseLyrics, already locked',
	"src/lib/components/NpLyrics.svelte engineOf(aiEngine.active('translate'))?.label": 'AI engine brand name, a constant in ai-engines.ts',
	'src/lib/components/NpPreviewEditor.svelte current.name': 't() copy',
	'src/lib/components/PageOg.svelte og.title': 'server-rendered for crawlers; the root layout locks document.title in the browser',
	'src/lib/components/SettingPicker.svelte o.label': 't() copy or a language endonym',
	'src/lib/components/SongBeatFeel.svelte pop.text': 't() copy',
	'src/lib/components/SyncReviewModal.svelte sec.title': 't() copy; its rows are locked when built',
	'src/lib/components/SyncReviewModal.svelte g.label': 't() copy; its rows are locked when built',
	'src/lib/components/ToastHost.svelte toast.action.label': 't() copy',
	'src/routes/(app)/+layout.svelte host.text': 't() copy around a names.dnTitle',
	'src/routes/(app)/settings/+page.svelte l.label': 'language endonym',
	'src/routes/(app)/settings/translation/+page.svelte s.label': 'language endonym'
};

type Node = { type: string; start: number; end: number; [k: string]: unknown };
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && typeof (v as Node).type === 'string';

function* children(n: Node): Generator<Node> {
	for (const v of Object.values(n)) {
		if (Array.isArray(v)) { for (const x of v) if (isNode(x)) yield x; }
		else if (isNode(v)) yield v;
	}
}

/** Source text an expression would print, minus what a names.* call already covers. */
function* printed(e: Node, src: string): Generator<string> {
	if (e.type === 'CallExpression') {
		const callee = e.callee as Node;
		if (/^names\.(dn\w+|zhLock)$/.test(src.slice(callee.start, callee.end))) return;
		// Only t(key, params) passes its arguments through to the screen; other calls decide for themselves.
		// Its first argument is a dictionary key, never text.
		if (src.slice(callee.start, callee.end) !== 't') return;
		for (const a of (e.arguments as Node[]).slice(1)) yield* printed(a, src);
		return;
	}
	if (/Function/.test(e.type)) return;
	if (e.type === 'ConditionalExpression') {
		yield* printed(e.consequent as Node, src);
		yield* printed(e.alternate as Node, src);
		return;
	}
	if (e.type === 'BinaryExpression' && e.operator !== '+') return;
	if (e.type === 'LogicalExpression' && e.operator === '&&') { yield* printed(e.right as Node, src); return; }
	if (e.type === 'MemberExpression') {
		if (!e.computed && FIELDS.has((e.property as { name?: string }).name ?? '')) yield src.slice(e.start, e.end);
		return;
	}
	for (const c of children(e)) yield* printed(c, src);
}

export function unlocked(src: string): string[] {
	const out: string[] = [];
	const walk = (n: Node, inAttr: boolean) => {
		if (n.type === 'Attribute') {
			if (!READABLE.has(n.name as string)) return;
			for (const c of children(n)) walk(c, true);
			return;
		}
		if (/Directive$|^SpreadAttribute$|^RenderTag$|^ConstTag$/.test(n.type)) return;
		if (n.type === 'ExpressionTag') { out.push(...printed(n.expression as Node, src)); return; }
		if (inAttr) return;
		for (const [k, v] of Object.entries(n)) {
			if (k === 'expression' || k === 'test' || k === 'key' || k === 'context') continue;
			for (const c of Array.isArray(v) ? v : [v]) if (isNode(c)) walk(c, false);
		}
	};
	walk((parse(src, { modern: true }) as unknown as { fragment: Node }).fragment, false);
	return out;
}

function templates(): string[] {
	return ['src/lib', 'src/routes'].flatMap((d) =>
		readdirSync(d, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.svelte')).map((f) => join(d, f))
	);
}

describe('CJK-DISPLAY-GATE — every template prints source text through the display lock', () => {
	it('SEEDED: the scanner sees a raw field and accepts a locked one', () => {
		expect(unlocked('<b>{s.title}</b>')).toEqual(['s.title']);
		expect(unlocked('<Row subtitle={`${n} · ${r.artist}`} />')).toEqual(['r.artist']);
		expect(unlocked("<i aria-label={t('x', { name: p.name })}></i>")).toEqual(['p.name']);
		expect(unlocked('<b>{t(g.label)}</b>')).toEqual([]); // a dictionary key
		expect(unlocked('<b>{names.dnTitle(s.title)}{names.zhLock(s.name)}</b>')).toEqual([]);
		expect(unlocked('{#if s.title}<b seed={s.title}>{s.title ? 1 : 2}</b>{/if}')).toEqual([]);
	});

	it('the page language is declared once, in the root layout, so every route has it (/tv included)', () => {
		const setters = templates().filter((f) => /documentElement\.lang\s*=[^=]/.test(readFileSync(f, 'utf8')));
		expect(setters).toEqual([join('src/routes', '+layout.svelte')]);
	});

	it('conv-690: the voice assistant\'s own answer is locked where the card sentence is built', () => {
		const sheet = readFileSync('src/lib/components/VoiceSheet.svelte', 'utf8');
		expect(sheet).toMatch(/case 'answer':\s*return names\.zhLock\(p\.text\);/);
	});

	// Svelte's compiler parses all 140 templates: 1.4 s of pure CPU when idle, past one test's 5 s
	// budget on a loaded host. One test per template: each has its own budget, and a leak names its file.
	const scanned = new Map<string, string[]>();
	const scan = (f: string) => {
		if (!scanned.has(f)) scanned.set(f, unlocked(readFileSync(f, 'utf8')).map((e) => `${f} ${e}`));
		return scanned.get(f)!;
	};
	const files = templates();

	it.each(files)('no template prints source text raw: %s', (f) => {
		expect([...new Set(scan(f))].filter((x) => !(x in EXEMPT))).toEqual([]);
	});

	it('no exemption is stale', () => {
		const exempt = Object.keys(EXEMPT);
		const found = files.filter((f) => exempt.some((x) => x.startsWith(`${f} `))).flatMap(scan);
		expect(exempt.filter((x) => !found.includes(x))).toEqual([]);
	});
});
