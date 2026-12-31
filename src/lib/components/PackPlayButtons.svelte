<script lang="ts">
	// PackPlayButtons — Play and Shuffle of every chart pack. The first playable song can take seconds to
	// find, so the pressed button turns its icon into the spinner and ignores a second press until then.
	import { Play, Shuffle } from '@lucide/svelte';
	import BusyIcon from '$lib/components/BusyIcon.svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { t } from '$lib/i18n';

	interface Props {
		onplay: () => Promise<void>;
		onshuffle: () => Promise<void>;
	}
	let { onplay, onshuffle }: Props = $props();

	type Action = 'play' | 'shuffle';
	let starting = $state<Action | null>(null);

	async function start(what: Action) {
		if (starting === what) return;
		starting = what;
		try {
			await (what === 'play' ? onplay() : onshuffle());
		} finally {
			// The other button may have taken over meanwhile; its spinner is its own.
			if (starting === what) starting = null;
		}
	}
</script>

<!-- aria-disabled, not disabled: a disabled button drops focus and greys out (as PackDownloadButton). -->
<button
	type="button"
	class="play btn-primary"
	aria-label={t('pack.play')}
	title={t('pack.play')}
	aria-busy={starting === 'play'}
	aria-disabled={starting === 'play'}
	onclick={() => start('play')}
	use:tapBounce
>
	{#if starting === 'play'}<BusyIcon busy size={22} />{:else}<Play size={22} fill="currentColor" />{/if}
</button>
<button
	type="button"
	class="btn-surface"
	aria-label={t('pack.shuffle')}
	title={t('pack.shuffle')}
	aria-busy={starting === 'shuffle'}
	aria-disabled={starting === 'shuffle'}
	onclick={() => start('shuffle')}
	use:tapBounce
>
	<BusyIcon busy={starting === 'shuffle'} icon={Shuffle} size={20} />
</button>

<style>
	button {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		cursor: pointer;
	}
	.play { width: 56px; height: 56px; }
</style>
