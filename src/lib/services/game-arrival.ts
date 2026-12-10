// game-arrival — the store-facing half of the `?game=songbeat` deep link (quick-261207-sblink).
// The decisions live in game-deep-link.ts (pure, node-tested); this file only wires them to the
// player, play history, the Deezer chart and the np-tab request. It adds no network path of its
// own: every request is inside deezerChart / resolveStub / armTrack, behind the apiFetch governor.
//
// 🔴 CLIENT-ONLY: imports the runes player store. Reach it only from browser code (root layout).
import { arriveTrack } from '$lib/services/share-arrival';
import { deezerChart } from '$lib/services/deezer';
import { resolveStub } from '$lib/services/discovery';
import { seatGameSong, type GameLink, type GameSeat } from '$lib/services/game-deep-link';
import { history } from '$lib/stores/history.svelte';
import { player } from '$lib/stores/player.svelte';
import { requestNpTab } from '$lib/stores/np-tab.svelte';
import { logAction } from '$lib/stores/actionLog.svelte';
import type { Track } from '$lib/sources/types';

/**
 * Seat a song, then open Now Playing on the game's tab. Call AFTER `player.restore()` settled, so
 * rung 1 (the restored last-played song) is seen. Returns the rung that seated the song; on 'none'
 * nothing opens and the visitor stays on the landing page they were sent to (honest, not stuck).
 */
export async function arriveGame(game: GameLink): Promise<GameSeat> {
	history.load(); // idempotent; home calls it too, but a deep link may land before home mounts
	const seat = await seatGameSong<Track>({
		hasCurrent: () => !!player.current,
		history: () => history.entries as unknown as Track[], // HistoryEntry IS the Track whitelist
		arrive: async (t) => (await arriveTrack(t)) !== 'notfound',
		chart: async () => (await deezerChart(10)).tracks,
		resolve: (s) => resolveStub(s.artist, s.title)
	});
	logAction('gameLink', { game, seat });
	if (seat === 'none' || !player.current) return 'none';
	// Song Beat is Now Playing's 'game' tab. The request is raised BEFORE the sheet mounts and
	// NowPlaying takes it as its opening tab (np-tab takePendingNpTab); the game's AUTO-PIN then
	// turns focus lock on as soon as the round exists.
	requestNpTab('game');
	player.expand();
	return seat;
}
