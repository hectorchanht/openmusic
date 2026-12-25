<!-- openmusic-academy-tap-to-define — the "Hear it" button, the same one in the definition sheet, the
     lesson page and the check. -->
<script lang="ts">
	import { Play } from '@lucide/svelte';
	import { getTerm, type TermId } from '$lib/data/glossary';
	import { exampleSong, hearWord, inCurrentSong } from '$lib/services/glossary-listen';
	import { toast } from '$lib/stores/toast.svelte';
	import { t } from '$lib/i18n';
	import { tapBounce } from '$lib/actions/tapBounce';

	let {
		id,
		blind = false,
		onresult
	}: {
		id: TermId;
		/** The check: always the example, and the label does not give the answer away. */
		blind?: boolean;
		onresult?: (r: 'ok' | 'fail') => void;
	} = $props();

	let busy = $state(false);
	const song = $derived(exampleSong(id));
	const here = $derived(!blind && getTerm(id).kind === 'part' && inCurrentSong(id));
	const label = $derived(
		blind ? t('academy.play') : here ? t('glossary.hearHere') : t('glossary.hearExample', { title: song.title, artist: song.artist })
	);

	async function hear() {
		if (busy) return;
		busy = true;
		const r = await hearWord(id, { exampleOnly: blind });
		busy = false;
		if (r === 'start') toast.show(t('glossary.spotMissing'), { duration: 4000 });
		if (r === 'miss') toast.show(t('home.unplayable'), { duration: 4000 });
		onresult?.(r === 'here' || r === 'example' ? 'ok' : 'fail');
	}
</script>

<button type="button" class="hear" class:busy disabled={busy} aria-busy={busy} onclick={hear} use:tapBounce>
	<span class="ic" aria-hidden="true">{#if busy}<span class="spin motion-always"></span>{:else}<Play size={18} fill="currentColor" />{/if}</span>
	<span class="lbl">{label}</span>
</button>

<style>
	.hear { position: relative; overflow: hidden; width: 100%; min-height: 48px; display: flex; align-items: center; justify-content: center; gap: 10px; padding: 10px 16px; border: none; border-radius: 12px; background: var(--color-primary); color: var(--color-on-primary); font: inherit; font-size: 0.9375rem; font-weight: 700; line-height: 1.3; cursor: pointer; }
	.hear:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
	.lbl { min-width: 0; overflow-wrap: anywhere; text-align: start; }
	.ic { flex: none; display: inline-grid; place-items: center; width: 18px; height: 18px; }
	.spin { width: 16px; height: 16px; border: 2px solid currentColor; border-inline-end-color: transparent; border-radius: 50%; animation: hear-spin 0.8s linear infinite; }
	.busy { cursor: progress; }
	.busy::after { content: ''; position: absolute; bottom: 0; left: 0; width: 40%; height: 3px; background: currentColor; animation: hear-bar 1.2s ease-in-out infinite; }
	@keyframes hear-spin { to { transform: rotate(360deg); } }
	@keyframes hear-bar { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
	@media (prefers-reduced-motion: reduce) { .spin, .busy::after { animation: none; } }
</style>
