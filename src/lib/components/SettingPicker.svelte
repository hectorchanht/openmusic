<script lang="ts" generics="V extends string">
	// quick-260919-ebi (F3) — THE one N-option settings picker. Two variants, one component:
	//
	//   variant='seg'     the existing labelled pill row (Chinese script, quality, up-next, …)
	//   variant='preview' live mini mockups the user taps to pick
	//
	// A second segmented-control implementation would itself be the defect this task exists to
	// remove, so the `seg` CSS below is lifted VERBATIM from translation/+page.svelte — the
	// quick-260919-2jo control is pixel-identical after adopting this.
	//
	// A11Y VOCABULARY, copied from the existing `.density-seg`/`.dseg-btn` on /settings/home rather
	// than invented: a wrapper role="group" + aria-label, and each option a REAL <button> with
	// aria-pressed. Real buttons are Tab-reachable and Enter/Space-operable, which is the whole
	// keyboard requirement — a roving-tabindex radiogroup would be more code and less robust.
	//
	// MOCK PRIMITIVES (the .mock-* classes below) are the shared box of parts every preview draws
	// from. They are declared :global() under the .mock wrapper this component owns, because a
	// `preview` snippet is compiled in the CALLING page's scope and would otherwise never match
	// these rules. The rules for writing one:
	//   - CSS/SVG only. No <img>, no `background-image: url(...)`, no network request. A preview
	//     that fetched a remote asset would leak a request (T-ebi-01) and break offline, for
	//     cosmetics.
	//   - Every colour is a THEME TOKEN, so dark and light are both correct with no per-theme
	//     branch. The one sanctioned exception is the Theme preview itself — see
	//     /settings/appearance, where the two cards are painted in literal palette values on
	//     purpose so the dark card looks dark while the light theme is active.
	//   - Any transition is wrapped in `@media (prefers-reduced-motion: no-preference)`.
	//   - Mocks are aria-hidden="true"; the option button's aria-label is the accessible name.
	import type { Component, Snippet } from 'svelte';
	import { tapBounce } from '$lib/actions/tapBounce';
	// quick-261023-perks: lock glyph for gated options (supporter themes).
	import { Lock } from '@lucide/svelte';

	let {
		options,
		value,
		onpick,
		label,
		variant = 'seg',
		disabled = false,
		iconOnly = false
	}: {
		/** `lang`: the option is a language named in itself (简体中文), so it is never script-converted. */
		options: { v: V; label: string; lang?: string; icon?: Component<{ size?: number }>; preview?: Snippet; locked?: boolean; lockLabel?: string }[];
		value: V;
		onpick: (v: V) => void;
		/** Group accessible name — the setting's own label. */
		label: string;
		variant?: 'seg' | 'preview';
		disabled?: boolean;
		/** seg only: render the option ICON alone. `label` still names the button for a11y. */
		iconOnly?: boolean;
	} = $props();
</script>

{#if variant === 'preview'}
	<div class="previews" role="group" aria-label={label}>
		{#each options as o (o.v)}
			<button
				class="card"
				class:on={value === o.v}
				class:locked={o.locked}
				aria-pressed={value === o.v}
				aria-label={o.locked && o.lockLabel ? `${o.label} — ${o.lockLabel}` : o.label}
				{disabled}
				onclick={() => onpick(o.v)}
				use:tapBounce
			>
				<span class="mock" aria-hidden="true">
					{#if o.preview}{@render o.preview()}{/if}
					{#if o.locked}<span class="lock"><Lock size={15} /></span>{/if}
				</span>
				<span class="cap">{o.label}</span>
				<!-- openmusic-pilot-fixes-2026-11-30 #7: a locked option SAYS how it unlocks (the
				     pilot saw a bare lock glyph); tapping it still opens the support sheet. -->
				{#if o.locked && o.lockLabel}<span class="lock-hint">{o.lockLabel}</span>{/if}
			</button>
		{/each}
	</div>
{:else}
	<div class="seg" class:disabled role="group" aria-label={label}>
		{#each options as o (o.v)}
			<button
				class:on={value === o.v}
				class:icon-only={iconOnly}
				aria-pressed={value === o.v}
				aria-label={o.label}
				lang={o.lang}
				{disabled}
				onclick={() => onpick(o.v)}
				use:tapBounce
			>
				{#if o.icon}<o.icon size={iconOnly ? 12 : 15} />{/if}
				{#if !iconOnly}{o.label}{/if}
			</button>
		{/each}
	</div>
{/if}

<style>
	/* ---- variant='seg' — carried VERBATIM from translation/+page.svelte ------------------- */
	/* quick-261007-hscroll: the seg scrolls horizontally (never clips, never squeezes) —
	   same pattern as the realufo.org chip rows: overflow-x + hidden scrollbar, options
	   flex:none + nowrap. `max-width: 100%` bounds the inline-flex box to its container. */
	.seg {
		display: inline-flex;
		/* quick-261120-segfix: a segmented control NEVER compresses inside a flex parent.
		   Its overflow-x:auto zeroes its automatic minimum size, so a height-capped flex
		   column (the LyricsSettingsSheet .sheet) crushed it to a clipped strip while every
		   sibling with a min-height or visible overflow survived. The control owns its
		   geometry (NO STRETCH); a host that cannot fit it must scroll, not squeeze it. */
		flex-shrink: 0;
		max-width: 100%;
		overflow-x: auto;
		scrollbar-width: none;
		-ms-overflow-style: none;
		background: var(--color-surface-2);
		border: 1px solid var(--color-border);
		border-radius: 999px;
		padding: 3px;
		gap: 3px;
	}
	.seg::-webkit-scrollbar {
		display: none;
		width: 0;
	}
	.seg.disabled {
		opacity: 0.5;
	}
	.seg button {
		background: none;
		border: none;
		color: var(--color-text-muted);
		padding: 7px 16px;
		border-radius: 999px;
		font-size: 0.8125rem;
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex: none;
		white-space: nowrap;
	}
	.seg button.on {
		background: var(--color-primary);
		color: var(--color-on-primary); /* quick-261102-rrb */
	}
	.seg button:disabled {
		cursor: default;
	}
	/* The compact icon-only form the per-context up-next rows use (was `.upnext-row .seg button`). */
	.seg button.icon-only {
		padding: 6px 12px;
		font-size: 0.75rem;
	}

	/* ---- variant='preview' — a responsive row of tappable mockup cards ------------------- */
	.previews {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
	}
	.card {
		flex: 1 1 130px;
		min-width: 120px;
		max-width: 220px;
		display: flex;
		flex-direction: column;
		gap: 8px;
		background: var(--color-surface-2);
		/* A 2px ring even when OFF, in a transparent colour, so selecting never reflows the row. */
		border: 2px solid transparent;
		outline: 1px solid var(--color-border);
		outline-offset: -3px;
		border-radius: var(--radius-md, 12px);
		padding: 10px;
		cursor: pointer;
		color: var(--color-text);
	}
	.card.on {
		border-color: var(--color-primary);
	}
	.card:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.cap {
		font-size: 0.75rem;
		color: var(--color-text-muted);
		text-align: center;
	}
	.card.on .cap {
		color: var(--color-primary);
	}
	/* quick-261023-perks: gated option — dimmed with a lock glyph over the preview. */
	.card.locked {
		opacity: 0.75;
	}
	.card.locked .mock {
		position: relative;
	}
	.lock-hint {
		display: block;
		font-size: 0.6875rem;
		line-height: 1.25;
		color: var(--color-text-muted);
		text-align: center;
	}
	.lock {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--color-text);
		background: rgba(0, 0, 0, 0.35);
		border-radius: var(--radius-sm, 6px);
	}

	/* ---- the shared mock primitives ------------------------------------------------------
	   :global() because `preview` snippets are compiled in the CALLING page's scope. Every rule
	   is nested under .mock, which this component owns, so nothing leaks app-wide. */
	.mock {
		display: block;
		background: var(--color-bg);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm, 6px);
		padding: 6px;
		overflow: hidden;
	}
	/* A full app-chrome frame: header on top, body in the middle, a docked bar at the bottom. */
	.mock :global(.mock-chrome) {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 5px;
		height: 74px;
	}
	/* A horizontal bar — a header strip, or the docked mini player. */
	.mock :global(.mock-bar) {
		display: flex;
		align-items: center;
		gap: 4px;
		background: var(--color-surface-2);
		border-radius: 4px;
		padding: 3px 4px;
		flex: none;
	}
	/* A stand-in for a line of text. Width comes from the caller (style:width). */
	.mock :global(.mock-line) {
		display: block;
		height: 4px;
		border-radius: 2px;
		background: var(--color-text);
		opacity: 0.75;
		flex: none;
	}
	.mock :global(.mock-line.dim) {
		background: var(--color-text-muted);
		opacity: 0.85;
	}
	.mock :global(.mock-line.accent) {
		background: var(--color-primary);
		opacity: 1;
	}
	/* A line of REAL (tiny) text, for the previews whose whole point is a label — the FLAC badge
	   sitting next to a song title, or artist-vs-lyric in the mini bar. Untranslated literals only
	   (a format name, a static demo song), so this never needs 15 versions. */
	.mock :global(.mock-text) {
		font-size: 0.4375rem;
		line-height: 1.3;
		color: var(--color-text);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		min-width: 0;
	}
	.mock :global(.mock-text.dim) {
		color: var(--color-text-muted);
	}
	/* quick-261020-lyr10: strikethrough for hidden preview mockups. */
	.mock :global(.mock-text.strike) {
		color: var(--color-text-muted);
		text-decoration: line-through;
		opacity: 0.6;
	}
	/* A cover tile. */
	.mock :global(.mock-tile) {
		display: block;
		aspect-ratio: 1 / 1;
		border-radius: 3px;
		background: var(--color-surface-2);
		border: 1px solid var(--color-border);
		flex: none;
	}
	/* A tiny pill — the FLAC badge, the Randomize chip, the search pill. */
	.mock :global(.mock-badge) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		font-size: 0.375rem;
		line-height: 1;
		letter-spacing: 0.3px;
		padding: 2px 4px;
		border-radius: 999px;
		background: var(--color-primary);
		color: var(--color-on-primary); /* quick-261102-rrb */
		flex: none;
	}
	.mock :global(.mock-badge.ghost) {
		background: var(--color-surface-2);
		border: 1px solid var(--color-border);
		color: var(--color-text-muted);
	}
	/* quick-260920-m0l: marks the ONE element a section actually configures. Without it a
	   preview pair asks the user to diff two cards to find what moved — which was the bug
	   reported against "Show search bar". Same accent-outline language as the Appearance wings
	   (quick-260920-kxz), but DECORATIVE: mocks are aria-hidden and take no focus, so this is a
	   pure "look here" marker, never an affordance.
	   `.slot` is the OFF half of a pair: the element is absent, so there is nothing to outline
	   and the card would read as "nothing here". An empty outlined box in its place says "this
	   is the slot that disappears". Callers size it — the shapes differ per element. */
	.mock :global(.mock-focus) {
		outline: 1.5px dashed color-mix(in srgb, var(--color-primary) 55%, transparent);
		outline-offset: 2px;
		background-color: color-mix(in srgb, var(--color-primary) 12%, transparent);
	}
	.mock :global(.mock-focus.slot) {
		background-color: transparent;
		/* `flex: none` or the empty box is a flex child with nothing to hold it open and
		   collapses to height 0 inside `.mock-chrome` (column) — the outline then draws as a
		   hairline and the OFF card is back to showing nothing. */
		flex: none;
	}
	/* Generic row/column helpers so a preview snippet never needs its own CSS. */
	.mock :global(.mock-row) {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.mock :global(.mock-col) {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
		flex: 1;
	}
	.mock :global(.mock-grid) {
		display: grid;
		gap: 3px;
	}

	/* Motion is OPT-IN behind no-preference (T-ebi-03): every mock is static by default, so a
	   reduce-motion user sees a correct still preview rather than a blank card. */
	@media (prefers-reduced-motion: no-preference) {
		.card {
			transition: border-color 0.15s ease;
		}
	}
</style>
