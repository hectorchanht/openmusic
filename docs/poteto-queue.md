# OpenMusic Poteto queue (2026-12-28 audit, main 36161905)

Baseline measured (gzip-9, client output): first download 449.9 KB gz
(JS closure 421.0 + inline CSS 28.9), SW precache 2372.9 KB gz,
total client output 2965.5 KB gz. Gate: `scripts/size-budget.mjs` in build.

## Landed 2026-12-28
- SW precache excludes lazy-only dict chunks / /show / og / 512 icons.
- NowPlaying + 7 overlay sheets dynamic-imported on first open.
- /show screenshots 2560→1280 wide (247 KB → 94 KB raw).

## Queue (estimated saving, next ratchet steps)
1. Shell-only SW precache (precache entry+layout+home closure; runtime-cache
   other routes on visit). Saves ~700–900 KB gz per install/deploy.
   Tradeoff: unvisited routes unavailable offline — needs Hector's call
   (offline-first doctrine vs bytes).
2. zh-convert dictionary (~600 KB gz lazy): serve a pruned char-table-only
   fold dict client-side, phrase table server-side. Saves ~400 KB gz for
   zh users' first conversion; identity-fold correctness must be re-pinned.
3. en i18n dictionary in first closure (~34 KB gz): split academy/glossary
   strings out of the boot dictionary. Saves ~10–15 KB gz first download.
4. Node-2 layout chunk: Nowbar (54 KB source) + TrackMenu chain still static.
   Lazy TrackMenu on first kebab. Saves ~15–25 KB gz first download.
5. CSS: layout stylesheet 113 KB raw (~18 KB gz) inlined in every HTML —
   split sheet/overlay CSS with their lazy chunks. Saves ~8 KB gz first.
6. taglib wasm 228 KB gz: already lazy + not precached. No action.
7. Furigana tables (~140 KB gz lazy): already excluded from precache;
   prune variants table if usage data shows it cold. ~30 KB gz.

## Periodic empirical re-verify (proposal, awaiting Hector's schedule OK)
- Every deploy: size-budget gate already fails the build over budget.
- Weekly: headless boot of live openmusic.lol (home render + tap a track +
  audio element reaches playing/buffering + NowPlaying expands), screenshot
  + first-download bytes archived; failure = P0 report same day.
- Monthly: re-audit numbers vs this file; lower budgets when queue lands.
