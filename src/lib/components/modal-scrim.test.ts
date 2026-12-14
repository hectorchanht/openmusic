import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
// quick-261214-scrim: ONE scrim primitive, no hand-rolled scrims left.
const compDir = resolve(__dirname);
describe('SCRIM-GATE modal scrim swallow', () => {
	it('ModalScrim swallows pointer+click and closes on click, not pointerdown', () => {
		const src = readFileSync(join(compDir, 'ModalScrim.svelte'), 'utf8');
		expect(src).toContain('onpointerdown={swallow}');
		expect(src).toContain('onclick={handleClick}');
		expect(src).toContain('stopPropagation');
		expect(src).toContain('pointer-events: auto');
		expect(src).toContain('position: fixed');
		expect(src).toContain('inset: 0');
	});
	it('no component hand-rolls a scrim button anymore', () => {
		for (const f of readdirSync(compDir).filter((x) => x.endsWith('.svelte'))) {
			if (f === 'ModalScrim.svelte') continue;
			const src = readFileSync(join(compDir, f), 'utf8');
			expect(src, f).not.toMatch(/<button class="(?:furi-)?scrim"/);
		}
	});
	it('ConfirmModal outside tap is the cancel path only', () => {
		const src = readFileSync(join(compDir, 'ConfirmModal.svelte'), 'utf8');
		expect(src).toMatch(/<ModalScrim[^>]*onclose=\{onclose\}/);
		expect(src.split('\n').find((l) => l.includes('<ModalScrim'))).not.toContain('onconfirm');
	});
	it('TrackMenu + pipeline sheet use ModalScrim', () => {
		expect(readFileSync(join(compDir, 'TrackMenu.svelte'), 'utf8')).toContain('<ModalScrim');
		expect(readFileSync(join(compDir, 'ActionPipelineBar.svelte'), 'utf8')).toContain('<ModalScrim');
	});
});
