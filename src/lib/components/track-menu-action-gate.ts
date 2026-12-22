import type { MenuActionId } from '$lib/services/track-menu-order';

// quick-261201-sharegate — THE TRACK MENU ACTION GATE (Hector 2026-11-23: "fix and gate with
// code on all menu function automatically").
//
// The iron rule (NO SILENT BREAKAGE, UI edition): a tap on ANY TrackMenu cell ends in exactly
// one of two ways —
//   (a) the action runs + observable feedback (a sheet, a toast, a navigation, a visible state
//       change, or the menu closing), or
//   (b) it cannot run + a toast that says why (+ the menu closes when there is nothing left to do).
// A third outcome — "nothing happened" — is a bug. Two of them shipped: Share opened its sheet
// and the overlay race killed it ~100ms later (quick-261201-sharegate), and the Download cell was
// `disabled` (a swallowed tap) for the whole time a download ran.
//
// This registry is the matrix the gate (track-menu-action-gate.test.ts) checks TrackMenu.svelte
// against. It is a `Record<MenuActionId, …>`, so a new action that is not registered here is a
// COMPILE error (svelte-check) AND a test failure (the test cross-checks the catalog, the cell
// table and EDIT_META) — nobody has to remember to add a test.
//
// The 2026-10-19 manual audit missed the downloading state; a hand audit will always miss a
// state. The gate walks every action × every state below, every time the suite runs.

export const MENU_STATES = ['streaming', 'downloading', 'downloaded', 'unresolved', 'offline'] as const;
export type MenuState = (typeof MENU_STATES)[number];

/** What the user observes after the tap. `hidden` = the cell does not render in that state
 *  (a hidden cell cannot be a dead tap). There is deliberately no "none". */
export type MenuFeedback = 'sheet' | 'toast' | 'nav' | 'state' | 'close' | 'hidden';

export interface MenuActionGate {
	/** Every function a tap on this cell can call — each must exist in TrackMenu.svelte, each
	 *  must be wired from the cell, and each body is audited for silent early returns. Inline
	 *  handlers are listed as `inline`. */
	handlers: readonly string[];
	/** Declared feedback per state — the matrix. Never empty. */
	states: Record<MenuState, readonly MenuFeedback[]>;
}

const all = (f: readonly MenuFeedback[]): Record<MenuState, readonly MenuFeedback[]> => ({
	streaming: f,
	downloading: f,
	downloaded: f,
	unresolved: f,
	offline: f
});
/** A cell that needs the song's identity (uid): a uid-less stub answers with the not-ready
 *  toast and closes (notReadyTap) instead of the old `disabled` dead cell. */
const needsUid = (f: readonly MenuFeedback[]) => ({ ...all(f), unresolved: ['toast', 'close'] as const });

export const MENU_ACTION_GATE: Record<MenuActionId, MenuActionGate> = {
	// gated(): resolve then play, or toast.noAudio on a failed/offline resolve; downloads skip the gate.
	remix: { handlers: ['onRemixTap', 'doRemix'], states: { ...all(['toast', 'state', 'close']), offline: ['toast'] } },
	playNext: { handlers: ['playNext', 'notReadyTap'], states: needsUid(['toast', 'state', 'close']) },
	download: {
		handlers: ['startDownload', 'downloadBusyTap', 'downloadedTap', 'openRemoveDownload', 'noImport', 'openDownloadPicker'],
		states: {
			streaming: ['toast', 'state'],
			// THE state the 2026-10-19 audit never covered: the cell was `disabled`.
			downloading: ['toast'],
			downloaded: ['toast', 'sheet'],
			unresolved: ['toast', 'state'],
			offline: ['toast']
		}
	},
	like: { handlers: ['like', 'notReadyTap'], states: needsUid(['toast', 'state']) },
	addQueue: { handlers: ['addQueue', 'notReadyTap'], states: needsUid(['toast', 'state', 'close']) },
	startRadio: { handlers: ['startRadio'], states: all(['toast', 'state', 'close']) },
	versions: { handlers: ['openVersions'], states: all(['sheet']) },
	changeCover: { handlers: ['openCoverPicker', 'notReadyTap'], states: needsUid(['sheet']) },
	changeLyrics: { handlers: ['openLyricsPicker', 'notReadyTap'], states: needsUid(['sheet']) },
	viewComments: { handlers: ['viewComments'], states: all(['nav', 'close']) },
	viewRelated: { handlers: ['viewRelated'], states: all(['nav', 'close']) },
	editTags: { handlers: ['inline'], states: { ...all(['sheet']), streaming: ['hidden'], unresolved: ['hidden'] } },
	addToPlaylist: { handlers: ['inline', 'notReadyTap'], states: needsUid(['sheet']) },
	customize: { handlers: ['enterEdit'], states: all(['state']) },
	repeat: { handlers: ['cycleRepeatMode'], states: all(['toast', 'state', 'close']) },
	shuffleQueue: { handlers: ['shuffleQueue'], states: all(['toast', 'state', 'close']) },
	clearQueue: { handlers: ['clearQueue'], states: all(['state', 'close']) },
	sleepTimer: { handlers: ['inline'], states: all(['sheet']) },
	goToArtist: { handlers: ['gotoArtist'], states: all(['nav']) },
	goToAlbum: { handlers: ['gotoAlbum'], states: { ...all(['nav']), offline: ['nav', 'toast'] } },
	// Share needs NO audio — it must open its sheet in every state, downloading included.
	share: { handlers: ['doShare'], states: all(['sheet', 'close']) },
	detail: { handlers: ['onDetailTap', 'doDetail'], states: { ...all(['sheet']), offline: ['sheet', 'toast'] } },
	downloadSource: {
		handlers: ['openDownloadPicker'],
		states: { ...all(['sheet']), downloading: ['hidden'], downloaded: ['hidden'], unresolved: ['toast', 'close'] }
	}
};

/** Pure: the action ids whose declared feedback is empty in some state (must be []). */
export function silentCells(gate: Record<string, MenuActionGate>): string[] {
	const out: string[] = [];
	for (const [id, g] of Object.entries(gate))
		for (const st of MENU_STATES) if (!g.states[st] || g.states[st].length === 0) out.push(`${id}@${st}`);
	return out;
}
