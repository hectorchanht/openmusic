// quick-261223-feel (Hector 2026-12-23: 「All game should have the same 打擊感 爽快，
// 不會因為模式唔同就唔好玩，目前只有 square 合格」) — ONE hit-feel kit for every
// Song Beat skin/mode. Square's feedback language, extracted: clear perfect moment,
// immediate click echo, judgment label pop + fade-out, per-grade haptics + synth
// accent from the same event tick, combo escalation. MISS never fires the hit stack.
import { WINDOW_PERFECT, type Judgment } from './songbeat';

export type FeelGrade = Judgment | 'ghost' | 'break';

/** True while the note sits inside the PERFECT window — the target glows NOW. */
export function isPerfectNow(signedDt: number): boolean {
	return Math.abs(signedDt) <= WINDOW_PERFECT;
}

/** Combo escalation: pop/echo scale grows with combo, capped (NO STRETCH geometry —
 *  the label scales inside its fixed slot, the component never resizes). */
export function comboScale(combo: number): number {
	return 1 + Math.min(Math.max(combo, 0), 50) / 125; // 1 → 1.4 at 50 combo
}

/** Per-grade impact weight: synth accent + haptic strength from the same tick.
 *  Miss/break/ghost = 0 — no hit stack, ever. */
export function feelWeight(j: FeelGrade): number {
	return j === 'perfect' ? 1 : j === 'great' ? 0.7 : j === 'good' ? 0.4 : 0;
}

/** Milestone combos get the extra kick (frame-flash tier in the Feel component). */
export function isComboMilestone(combo: number): boolean {
	return combo > 0 && combo % 25 === 0;
}
