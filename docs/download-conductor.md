# Download Conductor (openmusic-download-centre, Phase A)

One owner for every download and one picture of provider traffic, shared with playback.

## Pieces

| Layer | File | Role |
|---|---|---|
| Ledger (pure) | `src/lib/services/traffic/ledger.ts` | Per-provider capacity + health: bulkhead cap 2, playback reserve 1, dual EWMA (α 0.2), breaker (3 consecutive or ≥50% of last 10; slow = fail; open 60 s doubling to 15 min; half-open 1 probe; probation until 5 ok), AIMD caps, anti-herd jitter, panic mode. |
| Shared instance | `src/lib/services/traffic/shared.ts` | `trafficLedger` (the ONE instance) + `withProviderSlot(provider, lane, run, judge)`. |
| Scheduler (pure) | `src/lib/services/traffic/conductor.ts` | One queue. Global cap 3. Source + version assigned at dispatch. Failover ladder (own rung, then donors expanded lazily), full-jitter backoff in a delayed lane, aging (5 min reserve / 30 min promote), user > bulk, dedupe by key, cancel via AbortController, whole-percent progress coalescing, `monitorVisible`. |
| Store (state owner) | `src/lib/stores/downloads.svelte.ts` | `downloads` singleton: jobs, `stateFor(track)` (the single reader every surface uses), `centreState`, enqueue / cancel / retry / clearFinished. Lifecycle repaints immediately; progress throttled to 200 ms. |
| UI | `DownloadMonitor.svelte`, `DownloadCentre.svelte` | Monitor on the Nowbar top edge, mounted only while `downloads.visible`. Centre = bottom sheet. |

## Rules

- Background-only: every attempt calls `downloadTrack(..., { save: false, signal, onProgress })`.
  Nothing clicks an `<a download>`; this removes the iPad PWA blob-preview navigation. The one
  remaining anchor save is the album web zip (an explicit export).
- Entry points: DownloadControl, TrackMenu, SongRow, album download, heal, Canon upgrade, settings
  sweep and the player's corrupt-blob repair all call `downloads.enqueue` / `enqueueResult`.
- Playback resolves acquire a `playback` slot (never queued). Downloads admit only while total
  in-flight on that provider < cap − reserve, so a playing provider keeps a free slot.

## Duplicate state removed (one owner per fact)

`library.downloading`, `downloadDepth`, `downloadProgress`, `begin/endDownload`,
`setDownloadProgress`; DownloadControl `localBusy`; album `RESOLVE_POOL` / `TRANSFER_POOL` / gate /
donor pass; `downloadTrackWithDonor`. `downloadFromDonor` and donor stages in
`download-track.ts` remain but are unwired (do not re-wire; the conductor's ladder replaces them).

## Coverage inventory (2026-12-10)

- Before: 385 files / 7136 tests. After (merged with main 1c724557): 391 files / 7199 tests,
  all pass. `names.test.ts`' first case can time out at 5 s on a loaded full run (cold import
  after `vi.resetModules`); it passes alone and on reruns — a load race, not a logic failure.
  `svelte-check` unchanged (15 errors / 18 warnings, all pre-existing in cors-probe files).
- Seams: `ledger.test.ts` (19), `conductor.test.ts` (19), `shared.test.ts` (4),
  `download-state-surfaces.test.ts` (12: 季候風 cross-surface equality, structural reader check,
  monitor mounted only behind `downloads.visible`).
- Untested: real-network failover (executor is mocked); perf gate measured, not asserted.

## Not in Phase A

- Phase B metadata conductor, Phase C storage librarian (only the storage reading in the centre),
  Addendum 5 server-side R2 cache, SWR / negative caching / tiered cache / mid-stream failover /
  quality hysteresis.
- Perf gate: under a 20-job bulk load, tab navigation click → paint measured 191–531 ms (median
  ~280 ms) in headless Chromium against the native static build; the idle baseline measured
  331–532 ms. Downloads add no regression; the absolute < 200 ms target is not met app-wide.
