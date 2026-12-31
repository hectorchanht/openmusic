<script lang="ts">
	// PackDownloadButton — the Download all button of every chart pack. While the pack downloads it widens
	// into a pill with the shared DownloadRing and "9/62". Both are read from the library store, so they are
	// still there after leaving the page and coming back (Hector conv-747).
	import { Download } from '@lucide/svelte';
	import DownloadRing from '$lib/components/DownloadRing.svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	import { t } from '$lib/i18n';
	import { downloadPack } from '$lib/services/download-pack';
	import { library } from '$lib/stores/library.svelte';
	import { toast } from '$lib/stores/toast.svelte';

	interface Props {
		/** The pack's id: its job key, and its name in analytics. */
		pack: string;
		songs: readonly { artist: string; title: string }[];
		/** The zip / folder name, in the language on screen. */
		album: string;
	}
	let { pack, songs, album }: Props = $props();

	const job = $derived(library.packJobs[pack] ?? null);

	async function start() {
		const label = album;
		const r = await downloadPack(pack, songs, label);
		if (r) toast.show(r.total ? t('toast.albumSaved', { label, ...r }) : t('home.unplayable'));
	}
</script>

<!-- aria-disabled, not disabled (quick-261103-hdn): a disabled button drops focus and its aria-busy is
     never announced. The job claim already makes a press while busy a no-op. -->
<button
	type="button"
	class="btn-surface btn-accent"
	class:busy={job}
	aria-label={t('pack.downloadAll')}
	title={t('pack.downloadAll')}
	aria-busy={!!job}
	aria-disabled={!!job}
	onclick={start}
	use:tapBounce
>
	{#if job}
		<DownloadRing><Download size={16} /></DownloadRing>
		<span class="n" role="status" data-pack-progress>{job.done}/{job.total}</span>
	{:else}
		<Download size={20} />
	{/if}
</button>

<style>
	button {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 12px;
		min-width: 44px;
		height: 44px;
		padding: 0;
		border-radius: var(--radius-full);
		cursor: pointer;
	}
	.busy { padding: 0 14px; }
	.n { font-size: 0.78rem; font-weight: 600; font-variant-numeric: tabular-nums; }
</style>
