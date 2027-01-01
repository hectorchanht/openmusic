<script lang="ts">
	// KitSwitch — THE one on/off switch: the kit's Switch (a real checkbox with role="switch") at the
	// app's own 40x22 size and in its colours. The label is for assistive tech; a row that shows one
	// puts it beside the switch.
	import { tick } from 'svelte';
	import { Switch } from '@dawn-studio/astryx-svelte';

	let {
		label,
		checked,
		onchange,
		disabled = false,
		class: className = ''
	}: {
		label: string;
		checked: boolean;
		onchange: () => void;
		disabled?: boolean;
		class?: string;
	} = $props();

	// The store owns the value: if the caller did not take the change, the box goes back to it.
	async function flip(input: HTMLInputElement) {
		onchange();
		await tick();
		input.checked = checked;
	}
	// Space is play / pause everywhere in the app, so Enter flips a switch, as on any button here.
	function onkeydown(e: KeyboardEvent & { currentTarget: HTMLInputElement }) {
		if (e.key !== 'Enter' || e.repeat) return;
		e.preventDefault();
		e.currentTarget.click();
	}
	let input: HTMLInputElement | undefined;
</script>

<Switch
	{label}
	isLabelHidden
	bind:checked={() => checked, () => {}}
	isDisabled={disabled}
	class="om-switch {className}"
	onchange={() => input && flip(input)}
	{@attach (el: HTMLInputElement) => { input = el; }}
	{onkeydown}
/>

<style>
	:global(.om-switch.om-switch) { flex: none; font: inherit; }
	:global(.om-switch.om-switch .ax-switch__row) { display: flex; gap: 0; }
	:global(.om-switch.om-switch .ax-switch__control) { width: 40px; height: 22px; }
	:global(.om-switch.om-switch .ax-switch__track) { border-radius: 999px; background: var(--color-border); transition: background-color 0.15s ease; }
	:global(.om-switch.om-switch .ax-switch__thumb) { top: 2px; inset-inline-start: 2px; width: 18px; height: 18px; border-radius: 50%; background: #fff; box-shadow: none; transition: translate 0.15s ease; }
	:global(.om-switch.om-switch .ax-switch__input:checked + .ax-switch__track) { background: var(--color-primary); }
	:global(.om-switch.om-switch .ax-switch__input:checked + .ax-switch__track .ax-switch__thumb) { translate: 18px 0; }
	:global([dir='rtl'] .om-switch.om-switch .ax-switch__input:checked + .ax-switch__track .ax-switch__thumb) { translate: -18px 0; }
	:global(.om-switch.om-switch .ax-switch__input:focus-visible + .ax-switch__track) { outline: 2px solid var(--color-primary); outline-offset: 2px; }
	@media (prefers-reduced-motion: reduce) {
		:global(.om-switch.om-switch :is(.ax-switch__track, .ax-switch__thumb)) { transition: none; }
	}
</style>
