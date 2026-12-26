# Fetch cache inventory

Generated: `UPDATE_FETCH_INVENTORY=1 pnpm vitest --run src/lib/services/fetch-cache-gate.test.ts`. Do not edit by hand.
Client code only; the server routes have their own edge cache. Rules: `src/lib/services/fetch-cache.ts`.

100 call sites: 52 memoised, 12 writes, 36 opted out with a reason.

| File | Call | Cache | Reason |
|---|---|---|---|
| src/lib/analytics.ts | `fetch(apiUrl(path), { method: 'POST', headers: { 'content-type': 'applicatio…)` | write |  |
| src/lib/components/SupporterSheet.svelte | `apiFetch('/api/sponsored/verify', { method: 'POST', headers: { 'content-type': …)` | write |  |
| src/lib/services/artist-names.ts | `memoFetch(apiUrl(`/api/musicbrainz/artist?name=${encodeURIComponent(raw.trim())}…)` | memoised |  |
| src/lib/services/artist-names.ts | `memoFetch(apiUrl( `/api/musicbrainz/recording-artists?title=${encodeURIComponent…)` | memoised |  |
| src/lib/services/blob-store.ts | `fetch(Capacitor.convertFileSrc(uri))` | opt-out | local file on the device, no network |
| src/lib/services/blob-store.ts | `fetch(Capacitor.convertFileSrc(uri))` | opt-out | local file on the device, no network |
| src/lib/services/blob-store.ts | `fetch(Capacitor.convertFileSrc(uri))` | opt-out | local file on the device, no network |
| src/lib/services/charts.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/charts.ts | `apiFetch(`https://itunes.apple.com/${cc}/rss/topsongs/limit=100/genre=${genreId…)` | memoised |  |
| src/lib/services/comments.ts | `apiFetch(`/api/comments?k=${k}`, { signal })` | memoised |  |
| src/lib/services/comments.ts | `apiFetch('/api/comments', { method: 'POST', headers: { 'content-type': 'applica…)` | write |  |
| src/lib/services/comments.ts | `apiFetch('/api/comments', { method: 'POST', headers: { 'content-type': 'applica…)` | write |  |
| src/lib/services/cover-pick-shared.ts | `apiFetch(`/api/cover-pick?${pickQuery(keys)}`, { signal })` | memoised |  |
| src/lib/services/cover-pick-shared.ts | `apiFetch('/api/cover-pick', { method: 'POST', headers: { 'content-type': 'appli…)` | write |  |
| src/lib/services/deezer.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/deezer.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/deezer.ts | `apiFetch(buildDeezerSearchUrl(term, limit), { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/deezer.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/deezer.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/deezer.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/deezer.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/deezer.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/deezer.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/deezer.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/description.ts | `apiFetch('/api/ytmusic/description/' + encodeURIComponent(videoId), { signal: s…)` | memoised |  |
| src/lib/services/download-probe.ts | `fetch(url, { method: 'HEAD', referrerPolicy: 'no-referrer', signal: combined…)` | opt-out | measures a signed media url; the probe result is memoised |
| src/lib/services/download-probe.ts | `fetch(url, { headers: { Range: 'bytes=0-0' }, referrerPolicy: 'no-referrer',…)` | opt-out | measures a signed media url; the probe result is memoised |
| src/lib/services/download-track.ts | `fetch(url, { signal })` | opt-out | audio bytes, saved to disk once |
| src/lib/services/download-track.ts | `fetch(url)` | opt-out | audio bytes, saved to disk once |
| src/lib/services/download-track.ts | `fetch(directUrl, { signal: opts.signal })` | opt-out | audio bytes, saved to disk once |
| src/lib/services/download-track.ts | `fetch(directUrl)` | opt-out | audio bytes, saved to disk once |
| src/lib/services/embed-cover.ts | `fetch(dataUrl)` | opt-out | decodes an in-memory data: url, no network |
| src/lib/services/genius-client.ts | `apiFetch(p)` | memoised |  |
| src/lib/services/hls.ts | `fetch(u, { signal })` | opt-out | audio segments on signed urls, stitched once |
| src/lib/services/itunes-cover.ts | `memoFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/jbsou-fallback.ts | `apiFetch(path, { signal, noCache: 'signed audio url, expires' })` | opt-out | signed audio url, expires |
| src/lib/services/lastfm.ts | `apiFetch(`/api/lastfm/info?${qs}`)` | memoised |  |
| src/lib/services/lastfm.ts | `apiFetch(`/api/lastfm/discovery?${qs}`)` | memoised |  |
| src/lib/services/lyric-offset-shared.ts | `apiFetch(`/api/lyric-offset?k=${k}`, { signal })` | memoised |  |
| src/lib/services/lyric-offset-shared.ts | `apiFetch('/api/lyric-offset', { method: 'POST', headers: { 'content-type': 'app…)` | write |  |
| src/lib/services/lyric-original.ts | `apiFetch(`/api/musicbrainz/original?${qs}`)` | memoised |  |
| src/lib/services/lyrics-ovh.ts | `apiFetch(`${PATH}?${qs}`, { signal: combinedSignal(FETCH_TIMEOUT_MS, signal) })` | memoised |  |
| src/lib/services/media-artwork.ts | `fetch(url, { signal: AbortSignal.timeout(ART_FETCH_TIMEOUT_MS) })` | opt-out | image bytes, the browser cache holds them |
| src/lib/services/musicbrainz.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/musicbrainz.ts | `apiFetch(url, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/musicbrainz.ts | `apiFetch(`${TRACKS_PATH}?${qs.toString()}`, { signal: combinedSignal(signal) })` | memoised |  |
| src/lib/services/name-rescue.ts | `apiFetch(path, { signal: combinedSignal(LOOKUP_TIMEOUT_MS) })` | memoised |  |
| src/lib/services/resolve-cache-client.ts | `apiFetch(path, { signal: combinedSignal(signal), noCache: 'entry carries a shor…)` | opt-out | entry carries a short-lived play url |
| src/lib/services/resolve-cache-client.ts | `apiFetch(RESOLVE_PATH, { method: 'POST', headers: { 'content-type': 'applicatio…)` | write |  |
| src/lib/services/similar.ts | `apiFetch(`/api/similar?artist=${encodeURIComponent(clean)}&limit=${SIMILAR_ARTI…)` | memoised |  |
| src/lib/services/similar.ts | `apiFetch(`/api/lastfm/similar-tracks?artist=${encodeURIComponent(a)}&track=${en…)` | memoised |  |
| src/lib/services/song-cache.ts | `fetch(track.cover)` | opt-out | image warm-up INTO the browser cache |
| src/lib/services/songbeat-audio-source.ts | `fetch(u, { signal })` | opt-out | audio bytes on a signed url |
| src/lib/services/stream-url.ts | `apiFetch(`/api/stream-url?source=${source}&id=${encodeURIComponent(id)}`, { sig…)` | opt-out | signed url; kept with its own expiry in direct-url-cache |
| src/lib/services/translate.ts | `apiFetch('/api/translate', { method: 'POST', headers: { 'content-type': 'applic…)` | write |  |
| src/lib/services/video-stage.ts | `fetch(`/api/ytmusic/video/${encodeURIComponent(this.videoId)}?q=${this.cap}`…)` | opt-out | byte ranges of a video stream |
| src/lib/services/voice-capture.ts | `apiFetch(`/api/voice/transcribe?lang=${lang}`, { method: 'POST', headers: { 'co…)` | write |  |
| src/lib/services/ytmusic-native.ts | `CapacitorHttp.post({ url, method: 'POST', headers, data, connectTimeout: HOP_TIMEOUT_MS, …)` | write |  |
| src/lib/services/ytmusic-native.ts | `CapacitorHttp.get({ url, headers: { Range: 'bytes=0-' }, responseType: 'blob', connectTi…)` | opt-out | audio bytes on a signed url, saved to disk once |
| src/lib/sources/archive.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/audius.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/bandcamp.ts | `apiFetch(`/api/bandcamp/search?q=${encodeURIComponent(keyword)}`, { signal })` | memoised |  |
| src/lib/sources/bandcamp.ts | `apiFetch(`/api/bandcamp/resolve?id=${id}`, { signal, noCache: 'signed audio url…)` | opt-out | signed audio url, expires |
| src/lib/sources/bilibili.ts | `apiFetch(path, { signal})` | memoised |  |
| src/lib/sources/bilibili.ts | `apiFetch(path, { signal, noCache: 'signed audio url, expires' })` | opt-out | signed audio url, expires |
| src/lib/sources/ccmixter.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/fivesing.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/fivesing.ts | `apiFetch(path, { signal, noCache: 'signed audio url, expires' })` | opt-out | signed audio url, expires |
| src/lib/sources/gdnetease.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/gdnetease.ts | `apiFetch(urlPath, { signal, noCache: 'signed audio url, expires' })` | opt-out | signed audio url, expires |
| src/lib/sources/gdnetease.ts | `apiFetch(track.lrcUrl, { signal })` | memoised |  |
| src/lib/sources/jamendo.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/joox.ts | `fetch(u, { method, cache: 'no-store', redirect: 'follow', signal, ...extra })` | opt-out | asks whether this signed url answers right now |
| src/lib/sources/joox.ts | `apiFetch(path, { signal, noCache: 'self-heal needs the live row order' })` | opt-out | self-heal needs the live row order |
| src/lib/sources/joox.ts | `apiFetch(path, { signal, noCache: 'signed audio url, expires' })` | opt-out | signed audio url, expires |
| src/lib/sources/joox.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/kugou.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/kugou.ts | `apiFetch(path, { signal, noCache: 'signed audio url, expires' })` | opt-out | signed audio url, expires |
| src/lib/sources/kugou.ts | `apiFetch(lp, { signal })` | memoised |  |
| src/lib/sources/kuwo.ts | `apiFetch(path, { signal, noCache: 'signed audio url, expires' })` | opt-out | signed audio url, expires |
| src/lib/sources/kuwo.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/migu.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/migu.ts | `apiFetch(path, { signal, noCache: 'signed audio url, expires' })` | opt-out | signed audio url, expires |
| src/lib/sources/migu.ts | `apiFetch(lp, { signal })` | memoised |  |
| src/lib/sources/netease.ts | `apiFetch(url, { signal })` | memoised |  |
| src/lib/sources/netease.ts | `apiFetch(`/api/netease/lrc?id=${encodeURIComponent(track.songid)}`, { signal })` | memoised |  |
| src/lib/sources/netease.ts | `memoFetch(track.lrcUrl, { signal })` | memoised |  |
| src/lib/sources/qq.ts | `apiFetch(url, { signal, noCache: 'signed audio url, expires' })` | opt-out | signed audio url, expires |
| src/lib/sources/qq.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/suyin.ts | `apiFetch(url, { signal, noCache: 'search rows carry the signed audio url' })` | opt-out | search rows carry the signed audio url |
| src/lib/sources/ytmusic.ts | `apiFetch(path, { signal })` | memoised |  |
| src/lib/sources/ytmusic.ts | `apiFetch('/api/ytmusic/lyrics?videoId=' + encodeURIComponent(track.songid), { s…)` | memoised |  |
| src/lib/stores/auth.svelte.ts | `apiFetch(path, { noCache: 'per-user session data', ...init, credentials: 'inclu…)` | opt-out | per-user session data |
| src/lib/stores/player.svelte.ts | `fetch(url, { signal: sig, referrerPolicy: 'no-referrer' })` | opt-out | audio bytes, held as the prebuffered blob |
| src/lib/stores/player.svelte.ts | `fetch(resolved.audioUrl, { signal: sig, referrerPolicy: 'no-referrer' })` | opt-out | audio bytes, kept in the blob store |
| src/lib/stores/voice.svelte.ts | `apiFetch('/api/voice/intent', { method: 'POST', headers: { 'content-type': 'app…)` | write |  |
| src/routes/(app)/analytics/+page.svelte | `fetch(apiUrl('/api/analytics/report'), { headers: { authorization: `Bearer $…)` | opt-out | key-gated live report |
| src/routes/(app)/charts/boost/+page.svelte | `apiFetch(fresh ? `/api/boost/chart?t=${Date.now()}` : '/api/boost/chart', { noC…)` | opt-out | live chart: this page polls for the re-rank |
| src/routes/(app)/settings/activity/+page.svelte | `apiFetch('/api/diag', { method: 'POST', headers: { Authorization: `Bearer ${tok…)` | write |  |
| src/routes/(app)/supporters/+page.svelte | `apiFetch('/api/sponsored/supporters')` | memoised |  |
