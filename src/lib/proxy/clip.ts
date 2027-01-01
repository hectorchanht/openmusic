// Is a resolved audio link only a preview clip? (openmusic-netease-jbsou-30s-clip-2027-01-01)
//
// For a paid Netease song some resolvers hand out a 30 s or 45 s clip. It answers 206 audio/mpeg like the
// whole song, so only the file size tells them apart: a clip spread over the song's length is far below any
// real bitrate (15 kbit/s against 128 and up).
import { upstreamHead } from './http';

/** 40 kbit/s: below every full file seen, above every clip seen. */
const MIN_BYTES_PER_SECOND = 5_000;
/** Used when the caller does not know the song's length: more than a clip holds, less than a full file. */
const ASSUMED_SECONDS = 150;
const SIZE_MS = 3_000;

/** A song length from a query string: seconds, or undefined when absent or not a sane number. */
export function secondsParam(raw: string | null): number | undefined {
	const n = Number(raw);
	return Number.isFinite(n) && n > 0 && n < 86_400 ? n : undefined;
}

/** True only on proof. A file whose size cannot be read is let through, as before this check. Never throws. */
export async function isClip(url: string, seconds?: number): Promise<boolean> {
	try {
		const { status, headers } = await upstreamHead(url, SIZE_MS);
		const bytes = Number(headers['content-length']);
		return status === 200 && bytes > 0 && bytes < (seconds || ASSUMED_SECONDS) * MIN_BYTES_PER_SECOND;
	} catch {
		return false;
	}
}
