// Undo instead of "are you sure?": a change that can be put back happens at once, and the toast
// carries the way back. Keep ConfirmModal for what cannot be (delete a playlist, clear a library list).
import { t } from '$lib/i18n';
import { settings } from '$lib/stores/settings.svelte';
import { toast } from '$lib/stores/toast.svelte';

export const UNDO_MS = 5000;

export function undoToast(msg: string, undo: () => void): void {
	toast.show(msg, { action: { label: t('toast.undo'), run: undo }, duration: UNDO_MS });
}

/** Run a settings reset now and offer Undo. No Undo is offered when it could not work (storage blocked). */
export function resetWithUndo(reset: () => void, msg: string = t('settings.resetDone')): void {
	const restore = settings.snapshot();
	reset();
	if (restore) undoToast(msg, restore);
	else toast.show(msg);
}
