import { describe, it, expect } from 'vitest';
import { parseSectionMarker, songSections, sectionToHear, knownSong } from './song-sections';
import { parseLRC, reorderPairs } from './lrc';

const ids = (s: { id: string }[]) => s.map((x) => x.id);

describe('GLOSSARY-GATE: section markers in lyrics', () => {
	it.each([
		['[Chorus]', 'chorus'], ['[Verse 2: Freddie Mercury]', 'verse'], ['【副歌】', 'chorus'], ['（間奏）', 'interlude'],
		['Pre-Chorus:', 'prechorus'], ['[Chorus x2]', 'chorus'], ['～间奏～', 'interlude'], ['[Guitar Solo]', 'solo'], ['[サビ]', 'chorus']
	])('%s names a part', (text, id) => expect(parseSectionMarker(text)).toBe(id));

	it.each(['Bridge', 'London Bridge is falling down', '(oh oh oh)', 'We sing the chorus', '[BPM]', '唱到副歌先識喊', 'Hook', '[Refrain]', ''])(
		'%s is something to sing, not a marker',
		(text) => expect(parseSectionMarker(text)).toBeNull()
	);
});

describe('GLOSSARY-GATE: songSections labels only what is known', () => {
	it('uses the markers a lyric carries, at their own time', () => {
		const lines = parseLRC('[00:01.00][Verse 1]\n[00:01.50]a b c d\n[00:05.00]e f g h\n[00:09.00][Chorus]\n[00:09.50]la la la\n[00:13.00]la la');
		expect(songSections(lines, 15).filter((s) => s.from === 'marker').map((s) => [s.id, s.time])).toEqual([['verse', 1], ['chorus', 9]]);
	});

	it('never guesses a chorus from repeated lines', () => {
		const block = (t: number) => `[00:${t}.00]same words again\n[00:${t + 3}.00]and once more now`;
		expect(songSections(parseLRC([10, 16, 22, 28].map(block).join('\n')), 36)).toEqual([{ id: 'intro', time: 0, index: 0, from: 'gap' }]);
	});

	it('names long silences intro / interlude / outro, skipping credit lines, and ignores a breath', () => {
		const lrc = '[00:00.00]Some Song - Somebody\n[00:02.00]作詞：Somebody\n[00:20.00][00:23.00]one two three\n[00:26.00][00:29.00]four five six\n[01:00.00][01:03.00]seven eight nine';
		const s = songSections(parseLRC(lrc), 90, { artist: 'Somebody', title: 'Some Song' });
		expect(s.map((x) => [x.id, x.time, x.index])).toEqual([['intro', 0, 2], ['interlude', 29, 4], ['outro', 63, 5]]);
	});

	it('finds the parts of a known song in either script, and not in a cover', () => {
		const lrc = '[00:19.28][00:25.00]今天我 寒夜里看雪飘过\n[01:09.55][01:16.00]原谅我这一生不羁放纵爱自由\n[01:28.94][01:36.50]哪会怕有一天只你共我\n[01:43.39][01:50.00]今天我 寒夜里看雪飘过\n[02:08.66][02:15.00]原谅我这一生不羁放纵爱自由';
		const lines = parseLRC(lrc);
		const s = songSections(lines, 240, { artist: 'BEYOND', title: '海阔天空 (Live)' });
		expect(ids(s).slice(0, 6)).toEqual(['intro', 'verse', 'interlude', 'chorus', 'interlude', 'interlude']);
		expect(s.find((x) => x.id === 'chorus')?.time).toBeCloseTo(69.55);
		expect(s.some((x) => x.id === 'interlude' && Math.abs(x.time - 96.5) < 0.01)).toBe(true);
		expect(ids(songSections(lines, 240, { artist: 'Someone Else', title: '海阔天空' }))).not.toContain('chorus');
		expect(knownSong('Queen', 'We Will Rock You - Remastered 2011')?.title).toBe('We Will Rock You');
	});

	it('sectionToHear goes to the next one, wrapping to the first', () => {
		const s = [10, 60, 120].map((time) => ({ id: 'chorus' as const, time, index: 0, from: 'marker' as const }));
		expect(sectionToHear(s, 'chorus', 0)?.time).toBe(10);
		expect(sectionToHear(s, 'chorus', 60)?.time).toBe(120);
		expect(sectionToHear(s, 'chorus', 130)?.time).toBe(10);
		expect(sectionToHear(s, 'bridge', 0)).toBeNull();
	});
});

describe('GLOSSARY-GATE: example lyrics as the sources really send them (production, 2026-12-26)', () => {
	const at = (artist: string, title: string, lrc: string, dur: number) =>
		songSections(reorderPairs(parseLRC(lrc)), dur, { artist, title });
	it('a line and its Chinese translation at one timestamp: the solo after chorus 2, not the riff after chorus 1', () => {
		const s = at('Nirvana', 'Smells Like Teen Spirit', '[01:28.00]My libido\n[01:28.00]我的性慾\n[01:32.00]Hey, yay\n[01:32.00]嘿\n[01:48.00]I am worse at what I do best\n[01:48.00]我最擅長的卻做得更差\n[02:46.00]Hey, yay\n[02:46.00]嘿\n[03:34.00]And I forget just why I taste\n[03:34.00]我忘了為何要嘗', 301);
		const solo = s.filter((x) => x.id === 'solo');
		expect(solo).toHaveLength(1);
		expect(solo[0].time).toBeGreaterThan(166);
		expect(solo[0].time).toBeLessThan(172);
		expect(solo[0].index).toBe(8);
	});
	it('"Hello hello" split in short lines is still the pre-chorus', () => {
		const s = at('Nirvana', 'Smells Like Teen Spirit', '[00:25.00]Load up on guns\n[00:42.00]Hello hello\n[00:44.00]Hello how low\n[00:58.00]With the lights out', 300);
		expect(s.filter((x) => x.from === 'known').map((x) => x.id)).toEqual(['verse', 'prechorus', 'chorus']);
	});
});
