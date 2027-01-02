// zh-leak-openmusic-2026-12-13: the ONE place the Chinese script lock's TARGET is decided.
//
// The bug: `settings.zhScript` defaulted to 'zh-Hant' whatever the UI language was, so a
// browser at zh-CN got a Simplified UI (`<html lang="zh-Hans">`) with every song / artist / album
// name forced to Traditional (周杰倫, 擱淺, 你我怎麼兩清 …) — 85 script leaks on the home page.
//
// The fact "which script does this UI show" has one owner: `settings.appLang`. 'auto' (the new
// default) reads it, so the data→UI lock (names.applyLock, lyric-script, the address bar) always
// paints names in the UI's own script. A non-Chinese UI keeps the old default target, zh-Hant,
// so nothing changes for anyone but a zh-Hans UI. A Japanese UI gets no lock: kanji are not Chinese script. An explicit pick still wins: it is a user choice.
//
// Pure + leaf (no store imports): names.test mocks the settings store, and this must not care.

/** The persisted setting. Kept as a structural literal so `settings` stays a leaf store. */
export type ZhScriptChoice = 'auto' | 'off' | 'zh-Hant' | 'zh-Hans';

/** What the lock actually does: convert to one script, or leave the source untouched. */
export type ZhLockTarget = 'off' | 'zh-Hant' | 'zh-Hans';

/**
 * Resolve the setting against the UI language. Anything that is not a known member (a tampered
 * value that slipped load()'s guard) resolves to 'off' — byte-for-byte passthrough, never a throw.
 */
export function zhLockTarget(choice: string | undefined, appLang: string | undefined): ZhLockTarget {
	if (choice === 'off' || choice === 'zh-Hant' || choice === 'zh-Hans') return choice;
	// 桜 / 国 in a Japanese name are correct as they stand; a Traditional lock would show 櫻 / 國.
	if (choice === 'auto' && appLang === 'ja') return 'off';
	if (choice === 'auto') return appLang === 'zh-Hans' ? 'zh-Hans' : 'zh-Hant';
	return 'off';
}

/**
 * conv-675: with the script set to Traditional, ALL Simplified Chinese in the UI converts, the app's
 * own labels included. So a zh-Hans app under an explicit zh-Hant script reads the zh-Hant dictionary
 * (hand-written, better than converting zh-Hans on the fly). Every other pair keeps the app language.
 */
export function uiLang<L extends string>(appLang: L, choice: string | undefined): L | 'zh-Hant' {
	return appLang === 'zh-Hans' && choice === 'zh-Hant' ? 'zh-Hant' : appLang;
}
