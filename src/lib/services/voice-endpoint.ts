// When has the listener finished talking? (Hector 2026-11-23: "夠字數+停一停=當你講完，自動停")
//
// Two triggers, whichever comes first, both read off the live words the sheet already shows:
//  1. the words make a complete command (isCompleteCommand) and no new word came for SETTLE_MS;
//  2. the whole sentence was said twice (saidTwice): act at once, never wait for a third time.
// An unfinished sentence ("播張", "play the") never ends here, however long the pause is.
import { isCompleteCommand, saidTwice } from '$lib/services/voice-intent';

/** Silence after a complete command. Shorter cuts off a slow speaker between singer and title. */
export const SETTLE_MS = 1100;

export interface Endpointer {
	/** The live words, every time the recogniser updates them. */
	hear(text: string): void;
	cancel(): void;
}

export function createEndpointer(onEnd: (text: string, why: 'settled' | 'repeated') => void, settleMs = SETTLE_MS): Endpointer {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let last = '';
	return {
		hear(text) {
			if (text === last) return; // the recogniser repeats itself; only new words restart the clock
			last = text;
			clearTimeout(timer);
			const once = saidTwice(text);
			if (once) return onEnd(once, 'repeated');
			if (isCompleteCommand(text)) timer = setTimeout(() => onEnd(text, 'settled'), settleMs);
		},
		cancel() {
			clearTimeout(timer);
			last = '';
		}
	};
}
