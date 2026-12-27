<script lang="ts">
	// openmusic-genius-annotations — the lyrics MEANING layer (Hector 2026-11-19).
	//
	// Design call (left open by the brief: new tab vs in-place): IN PLACE. The Meanings toggle in
	// the lyrics header swaps the synced karaoke pane for this reading view inside the same pane,
	// and NowPlaying opens the sheet to `full`, so the cover collapses to the pinned top Nowbar and
	// the long lyrics+meanings get the room. Reasons: no new route to keep in sync, the song keeps
	// playing under the same chrome, and one tap returns to synced lyrics.
	//
	// The view reads OpenMusic's OWN lyrics (the same derivation NpLyrics uses) and pins Genius
	// referents onto them (alignMeanings). Genius never supplies the lyric text. Attribution +
	// link-back sit at the top whenever annotations show (Genius terms).
	import { player } from '$lib/stores/player.svelte';
	import { names } from '$lib/stores/names.svelte';
	import { t } from '$lib/i18n';
	import GlossaryText from '$lib/components/GlossaryText.svelte';
	import GlossaryChip from '$lib/components/GlossaryChip.svelte';
	import { parseSectionMarker } from '$lib/services/song-sections';
	import LoadingState from '$lib/components/LoadingState.svelte';
	import { readLyrics } from '$lib/stores/lyric-pins.svelte';
	import { parseLyrics } from '$lib/stores/lyric-script.svelte';
	import { reorderPairs, splitParenLines } from '$lib/services/lrc';
	import { alignMeanings, geniusSearchUrl, type GeniusResult, type GeniusReferent } from '$lib/services/genius';
	import { loadMeanings } from '$lib/services/genius-client';
	import { BadgeCheck, ExternalLink, BookOpenText } from '@lucide/svelte';

	const track = $derived(player.current);
	const lines = $derived<string[]>(
		(() => {
			const src = readLyrics(track);
			return src ? splitParenLines(reorderPairs(parseLyrics(src))).map((l) => l.text) : [];
		})()
	);

	let result = $state<GeniusResult | null>(null);
	let open = $state<Set<number>>(new Set());

	$effect(() => {
		const tk = track;
		result = null;
		open = new Set();
		if (!tk) return;
		const uid = tk.uid;
		void loadMeanings(tk.artist ?? '', tk.title ?? '').then((r) => {
			if (player.current?.uid === uid) result = r;
		});
	});

	const referents = $derived<GeniusReferent[]>(result?.status === 'ok' ? result.referents : []);
	const byId = $derived(new Map(referents.map((r) => [r.id, r])));
	const align = $derived(alignMeanings(lines, referents));
	const covered = $derived(new Set([...align.spans.values()].flat()));
	const deepLink = $derived(result?.searchUrl ?? (track ? geniusSearchUrl(track.artist, track.title) : 'https://genius.com'));

	function toggle(id: number) {
		const next = new Set(open);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		open = next;
	}
</script>

{#snippet note(r: GeniusReferent)}
	{@const part = parseSectionMarker(r.fragment)}
	<div class="note" id="mn-{r.id}">
		{#if part}<div><GlossaryChip id={part} /></div>{/if}
		{#each r.annotations.slice(0, 2) as a, k (k)}
			<div class="anno">
				{#if a.verified}
					<span class="verified"><BadgeCheck size={14} aria-hidden="true" />{t('meanings.verified')}</span>
				{/if}
				<p><GlossaryText text={names.zhLock(a.body)} /></p>
			</div>
		{/each}
		{#if r.url}
			<a class="more" href={r.url} target="_blank" rel="noopener noreferrer">{t('meanings.readOnGenius')}<ExternalLink size={12} aria-hidden="true" /></a>
		{/if}
	</div>
{/snippet}

<section class="meanings" aria-label={t('meanings.title')}>
	{#if !result}
		<LoadingState label={t('meanings.loading')} lines={12} />
	{:else if result.status === 'ok' && referents.length}
		<header class="credit">
			<span>{t('meanings.poweredBy')}</span>
			<a href={result.song.url} target="_blank" rel="noopener noreferrer">{t('meanings.openGenius')}<ExternalLink size={12} aria-hidden="true" /></a>
		</header>
		<div class="read">
			{#each lines as text, i (i)}
				{@const ids = align.byLine.get(i) ?? []}
				{#if ids.length}
					{#each ids as id (id)}
						{@const r = byId.get(id)}
						{#if r}
							<button class="ln marked" class:on={open.has(id)} aria-expanded={open.has(id)} aria-controls="mn-{id}" onclick={() => toggle(id)}>
								{#each align.spans.get(id) ?? [i] as j (j)}<span class="frag">{lines[j]}</span>{/each}
							</button>
							{#if open.has(id)}{@render note(r)}{/if}
						{/if}
					{/each}
				{:else if !covered.has(i)}
					<p class="ln">{text}</p>
				{/if}
			{/each}
			{#if align.unplaced.length}
				<h3 class="extra">{t('meanings.more')}</h3>
				{#each align.unplaced as id (id)}
					{@const r = byId.get(id)}
					{#if r}
						<button class="ln marked quote" class:on={open.has(id)} aria-expanded={open.has(id)} aria-controls="mn-{id}" onclick={() => toggle(id)}>{r.fragment}</button>
						{#if open.has(id)}{@render note(r)}{/if}
					{/if}
				{/each}
			{/if}
		</div>
	{:else}
		<div class="none">
			<BookOpenText size={28} aria-hidden="true" />
			<p>{result.status === 'ok' ? t('meanings.none') : t('meanings.explore')}</p>
			<a class="go btn-ghost" href={deepLink} target="_blank" rel="noopener noreferrer">{t('meanings.openGenius')}<ExternalLink size={14} aria-hidden="true" /></a>
		</div>
	{/if}
</section>

<style>
	.meanings { padding: 4px 16px 32px; }
	.credit { position: sticky; top: 0; z-index: 1; display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 0 8px; font-size: 0.6875rem; color: var(--color-text-muted); background: var(--color-bg); }
	.credit a, .more { display: inline-flex; align-items: center; gap: 4px; color: var(--color-primary); text-decoration: none; text-underline-offset: 3px; }
	.credit a:hover, .more:hover { text-decoration: underline; }
	.read { display: flex; flex-direction: column; gap: 10px; max-width: 65ch; margin: 0 auto; }
	.ln { margin: 0; font-size: calc(1rem * var(--fs-lyrics, 1)); line-height: 1.45; color: var(--color-text-muted); overflow-wrap: anywhere; }
	button.ln { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; text-align: start; font: inherit; font-size: calc(1rem * var(--fs-lyrics, 1)); background: none; border: none; padding: 0; cursor: pointer; }
	.marked .frag { color: var(--color-text); background: color-mix(in srgb, var(--color-primary) 16%, transparent); box-decoration-break: clone; -webkit-box-decoration-break: clone; padding: 1px 4px; border-radius: 4px; transition: background-color 0.18s ease-out; }
	.marked:hover .frag, .marked.on .frag { background: color-mix(in srgb, var(--color-primary) 30%, transparent); }
	.marked:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 3px; border-radius: 4px; }
	.quote { font-style: italic; }
	.note { padding: 10px 12px; margin: -2px 0 4px; border-radius: 10px; background: var(--color-surface-2); color: var(--color-text); font-size: 0.875rem; line-height: 1.55; display: flex; flex-direction: column; gap: 10px; }
	.anno p { margin: 0; white-space: pre-line; }
	.verified { display: inline-flex; align-items: center; gap: 4px; margin-bottom: 4px; font-size: 0.6875rem; font-weight: 600; color: var(--color-primary); }
	.more { font-size: 0.75rem; align-self: flex-start; }
	.extra { margin: 18px 0 0; font-size: 0.75rem; font-weight: 600; color: var(--color-text-muted); }
	.none { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 32px 16px; color: var(--color-text-muted); text-align: center; font-size: 0.875rem; }
	.none p { margin: 0; max-width: 32ch; }
	.go { display: inline-flex; align-items: center; gap: 4px; text-decoration: none; min-height: 40px; padding: 8px 18px; border-radius: 999px; }
	@media (prefers-reduced-motion: reduce) { .marked .frag { transition: none; } }
</style>
