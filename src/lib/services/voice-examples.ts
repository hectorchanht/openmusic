// What the sheet teaches: sentences that really work, in the language being spoken (the chip, not the
// UI language). voice-examples.test.ts parses every line, so an example the app cannot do fails.
import type { VoiceIntentKind, VoiceLang } from '$lib/services/voice-intent';

/** What must be true now for the example to work. */
type Needs = 'song' | 'volume' | 'liked';
export interface VoiceExample { text: string; kind: VoiceIntentKind; needs?: Needs }

/** Three groups, one line of each is on screen: play something, control it, keep it. */
export const VOICE_EXAMPLES: Record<VoiceLang, readonly (readonly VoiceExample[])[]> = {
	yue: [
		[
			{ text: '播張學友嘅吻別', kind: 'play_song' },
			{ text: '播啲粵曲', kind: 'play_genre' },
			{ text: '播張學友嘅歌', kind: 'play_artist' },
			{ text: '播幾首鄧麗君', kind: 'play_artist' },
			{ text: '播啲輕鬆嘅歌', kind: 'play_genre' }
		],
		[
			{ text: '下一首', kind: 'next', needs: 'song' },
			{ text: '暫停', kind: 'pause', needs: 'song' },
			{ text: '重播呢首', kind: 'repeat_one', needs: 'song' },
			{ text: '大聲啲', kind: 'volume_up', needs: 'volume' },
			{ text: '上一首', kind: 'previous', needs: 'song' },
			{ text: '隨機播', kind: 'shuffle_on', needs: 'song' }
		],
		[
			{ text: '加去我鍾意嘅歌', kind: 'like', needs: 'song' },
			{ text: '下載呢首', kind: 'download', needs: 'song' },
			{ text: '加入歌單', kind: 'add_to_playlist', needs: 'song' },
			{ text: '播我鍾意嘅歌', kind: 'play_liked', needs: 'liked' }
		]
	],
	cmn: [
		[
			{ text: '播放月亮代表我的心', kind: 'play_song' },
			{ text: '播放粵劇', kind: 'play_genre' },
			{ text: '播放周杰倫的歌', kind: 'play_artist' },
			{ text: '播放輕鬆的歌', kind: 'play_genre' }
		],
		[
			{ text: '下一首', kind: 'next', needs: 'song' },
			{ text: '暫停', kind: 'pause', needs: 'song' },
			{ text: '單曲循環', kind: 'repeat_one', needs: 'song' },
			{ text: '大聲一點', kind: 'volume_up', needs: 'volume' },
			{ text: '隨機播放', kind: 'shuffle_on', needs: 'song' }
		],
		[
			{ text: '收藏這首歌', kind: 'like', needs: 'song' },
			{ text: '下載這首歌', kind: 'download', needs: 'song' },
			{ text: '加入歌單', kind: 'add_to_playlist', needs: 'song' },
			{ text: '播放我喜歡的歌', kind: 'play_liked', needs: 'liked' }
		]
	],
	en: [
		[
			{ text: 'Play Hello by Adele', kind: 'play_song' },
			{ text: 'Play Cantonese opera', kind: 'play_genre' },
			{ text: 'Play songs by Queen', kind: 'play_artist' },
			{ text: 'Play some relaxing songs', kind: 'play_genre' }
		],
		[
			{ text: 'Next song', kind: 'next', needs: 'song' },
			{ text: 'Pause', kind: 'pause', needs: 'song' },
			{ text: 'Repeat this song', kind: 'repeat_one', needs: 'song' },
			{ text: 'Volume up', kind: 'volume_up', needs: 'volume' },
			{ text: 'Shuffle on', kind: 'shuffle_on', needs: 'song' }
		],
		[
			{ text: 'Like this song', kind: 'like', needs: 'song' },
			{ text: 'Download this song', kind: 'download', needs: 'song' },
			{ text: 'Add to playlist', kind: 'add_to_playlist', needs: 'song' },
			{ text: 'Play my liked songs', kind: 'play_liked', needs: 'liked' }
		]
	]
};

/** Three lines: one per group that works right now, else one more to play; `turn` moves each group on, so every visit teaches new ones. */
export function examplesFor(lang: VoiceLang, can: Record<Needs, boolean>, turn: number): VoiceExample[] {
	const groups = VOICE_EXAMPLES[lang];
	return groups.map((group, i) => {
		const usable = group.filter((x) => !x.needs || can[x.needs]);
		return usable.length ? usable[turn % usable.length] : groups[0][(turn + i) % groups[0].length];
	});
}
