// TIP-ONLY-GATE (conv-692, conv-693, conv-695; Hector 2026-10-23, this app only):
//   1. chart packs are free: nothing on a chart page asks for supporter status or opens the tip sheet;
//   2. no "supporter perks" and no monthly-subscription wording anywhere in the copy;
//   3. the support surface shows the tip only.
// The album and discography ZIP unlock is a separate decision (180c3369) and stays; see bulk-download-e2e.test.ts.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(p, 'utf-8');
/** Source without comments, so a note about the old gate is not taken for the gate. */
const code = (p: string) =>
	read(p)
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/(^|\s)\/\/.*$/gm, '$1');

const CHARTS = 'src/routes/(app)/charts';
const SUPPORT_SURFACES = [
	'src/lib/components/SupporterSheet.svelte',
	'src/lib/components/SponsoredStrip.svelte',
	'src/routes/(app)/supporters/+page.svelte'
];

const SUPPORTER_GATE =
	/\bisSupporter\b|\bSUPPORTER_(?:KEY|TIER)|\bdawn_supporter|\bauth\.supporter\b|\bsupport\.(?:isSupporter|openSheet|sheetOpen)\b|support\.bulkLocked|pack\.downloadGate/;
const PERK = /supporter[\s-]*(?:only\s+)?perks?\b|支持者(?:專屬|专属)?(?:福利|特權|特权|功能)/i;
// A recurring charge, in the languages the app ships.
const RECURRING =
	/\bmonthly\b|\b(?:per|a|each|every) month\b|\/\s?mo(?:nth)?\b|\bsubscri(?:be|ption)s?\b|月費|月费|每月|包月|訂閱|订阅|mensuel|abonnement|monatlich|\babo\b|mensual|suscripci|mensal|assinatura|mensile|abbonament|ежемесяч|подписк|(?<!\p{L})aylık|abonelik|hàng tháng|bulanan|langganan|รายเดือน|मासिक|सदस्यता|شهري|اشتراك/iu;
// "no subscriptions, no monthly fees" is the promise itself.
const PROMISE = /\bno (?:monthly fees?|subscriptions?)\b|[無无](?:訂閱|订阅|月費|月费)/gi;
const recurring = (s: string) => RECURRING.test(s.replace(PROMISE, ''));

function walk(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]
	);
}
/** The chart pages, every component they render, and the download services they call. */
function chartFiles(): string[] {
	const seen = new Set(walk(CHARTS).filter((f) => /\.(svelte|ts)$/.test(f) && !f.includes('.test.')));
	for (const f of seen)
		for (const [, p] of read(f).matchAll(/from\s+'\$lib\/([^']+)'/g)) {
			const target = `src/lib/${p}${p.endsWith('.svelte') ? '' : '.ts'}`;
			if ((p.endsWith('.svelte') || p.startsWith('services/download')) && existsSync(target)) seen.add(target);
		}
	return [...seen];
}
const locales = () =>
	readdirSync('src/lib/i18n').filter((f) => /^[a-z]{2}(-\w+)?\.ts$/.test(f)).map((f) => `src/lib/i18n/${f}`);
const strings = (p: string) => [...read(p).matchAll(/^\s*"([\w.-]+)":\s*"((?:[^"\\]|\\.)*)"/gm)].map(([, k, v]) => ({ k, v }));

describe('TIP-ONLY-GATE', () => {
	it('chart packs are free: no supporter state, tip sheet or gate copy on a chart page', () => {
		const files = chartFiles();
		expect(files.filter((f) => f.startsWith(CHARTS)).length).toBeGreaterThan(8);
		expect(files).toContain('src/lib/services/download-pack.ts');
		expect(files).toContain('src/lib/services/download-album.ts');
		expect(files.filter((f) => SUPPORTER_GATE.test(code(f)))).toEqual([]);
	});

	it('every chart pack still offers its download', () => {
		const packs = ['cantopop-2026', 'jpop-2026', 'kpop-2026', 'mandopop-2026', 'western-2026', 'songs-of-year/[year]/[country]'];
		for (const p of packs) expect(code(`${CHARTS}/${p}/+page.svelte`), p).toMatch(/<PackDownloadButton\s/);
	});

	it('no locale sells supporter perks, a chart-pack gate or a monthly plan', () => {
		const files = locales();
		expect(files.length).toBeGreaterThanOrEqual(15);
		const bad = files.flatMap((f) =>
			strings(f)
				// free.flexCost says what the hosting costs the developer; nobody is charged.
				.filter(({ k, v }) => k.startsWith('pack.downloadGate') || PERK.test(v) || (k !== 'free.flexCost' && recurring(v)))
				.map(({ k, v }) => `${f} ${k}: ${v}`)
		);
		expect(bad).toEqual([]);
	});

	it('the support surface shows the tip only', () => {
		for (const f of SUPPORT_SURFACES) {
			expect(PERK.test(code(f)), f).toBe(false);
			expect(recurring(code(f)), f).toBe(false);
		}
		const sheet = code(SUPPORT_SURFACES[0]);
		expect(sheet).toContain('href={TIP_JAR_URL}');
		expect(sheet).toContain("t('support.tipNote')");
	});

	it('the wording check tells a charge from the promise', () => {
		for (const s of ['SUPPORTER PERKS', 'Supporter perks from $5/mo', '支持者福利']) expect(PERK.test(s), s).toBe(true);
		for (const s of ['$5 per month', 'Subscribe', '每月 $5', '5 €/mo', 'Abonnement', 'подписка']) expect(recurring(s), s).toBe(true);
		for (const s of ['One-time only — no subscriptions, no monthly fees.', '單次打賞，無訂閱、無月費。']) expect(recurring(s), s).toBe(false);
	});
});
