<script lang="ts">
	// InlineTextForm — asks for one line of text in place, instead of the browser's own prompt box
	// (which breaks the app's look, and some WebViews do not show it at all).
	// The caller mounts it when the text is needed and unmounts it on submit / cancel.
	import { onMount } from 'svelte';
	import { Check, X } from '@lucide/svelte';
	import { Button, TextInput } from '@dawn-studio/astryx-svelte';
	import AxScope from '$lib/components/AxScope.svelte';
	import { t } from '$lib/i18n';

	interface Props {
		/** Field label (already translated by the caller). */
		label: string;
		/** What the submit button does (already translated); it is the button's name. */
		submitLabel: string;
		/** Gets the trimmed text; never called with an empty one. */
		onsubmit: (value: string) => void;
		oncancel: () => void;
	}
	let { label, submitLabel, onsubmit, oncancel }: Props = $props();

	let value = $state('');
	let form: HTMLFormElement | undefined = $state();
	onMount(() => form?.querySelector('input')?.focus());
</script>

<AxScope>
	<form
		class="inline-text"
		bind:this={form}
		onsubmit={(e) => {
			e.preventDefault();
			const clean = value.trim();
			if (clean) onsubmit(clean);
		}}
	>
		<TextInput {label} autocomplete="off" bind:value />
		<div class="row">
			<Button variant="secondary" size="lg" class="om-half" aria-label={t('tags.cancel')} title={t('tags.cancel')} onclick={oncancel}><X size={18} /></Button>
			<Button variant="primary" size="lg" type="submit" class="om-half" aria-label={submitLabel} title={submitLabel} disabled={!value.trim()}><Check size={18} /></Button>
		</div>
	</form>
</AxScope>

<style>
	.inline-text { display: flex; flex-direction: column; gap: 10px; padding: 8px 4px; }
	.row { display: flex; gap: 8px; }
	.row :global(.om-half) { flex: 1; }
</style>
