# Per-source CORS probe — results (2026-12-01)

Hector's order, 2026-10-20: "試晒 CORS 睇下仲有邊個搬得走, how faster it can be".
The order was lost, then recovered by the 2026-12-01 lost-request sweep (item L7). This page reruns the
probe and reports the results.

## 一句講晒

- **4 個 source 可以搬做 browser-direct**（upstream 有送 `Access-Control-Allow-Origin: *`，而且冇 secret、冇特別 header）：
  **jamendo、audius、archive、gdnetease**。netease search 同 suyin 早已係 direct。
- **但係快唔到幾多。** 由呢部 Mac 量：jamendo、audius、archive 每次 search 快約 50–95 ms（14–22%）。
  gdnetease 走 direct 仲**慢**咗 109 ms。10 月講嘅「慳 ~1 s proxy hop」喺呢度量唔到。
  個 proxy 由 Cloudflare edge 打 upstream，本身已經好快。
- **其餘 10 個搬唔走**：kuwo、kugou、ccmixter、bandcamp 冇 CORS header。joox 要 secret token。
  migu 要偽造 Referer。5sing 只有 http。bilibili 要簽名同 cookie。ytmusic 要 innertube header，preflight 回 403。
  qq 而家 upstream 死咗（見下面）。
- **⚠ QQ search 而家壞咗**：`tang.api.s01s.cn` 10 秒內冇回應，`openmusic.lol/api/qq/search` 回 500
  （2026-12-01 20:16 UTC 同 20:19 UTC 兩次都係）。fallback race 有其他 source 頂住，但 qq 係 resolve floor 嘅一員。
- **建議：唔好為咗速度搬 source。** 最多只慳 ~90 ms。搬嘅代價係失咗 proxy 嘅 edge cache（search 300 s–1 h）、
  失咗 server-side retry，仲要喺 client 開多條 TLS connection。真正值得追嘅係 qq 個 outage。

## Results

Run 2026-12-01 20:19 UTC, 5 samples per side, median ms. Each sample uses a different query. The proxy URL
carries a `_cb` cache-buster, so its edge cache cannot make it look faster than it is (the adapters drop
unknown params, but the param is part of the edge-cache key). Command: `node scripts/cors-probe.mjs --samples 5`.

| source | today | ACAO (direct) | preflight | blocker | verdict | direct ms | proxy ms | saving | action |
|---|---|---|---|---|---|---|---|---|---|
| netease | direct | * | not needed | — | direct-ok | 338 | 427 | 89 ms (21%) | already direct |
| qq | proxy | (none) | not needed | — | upstream-down | — | — | — | stay on proxy |
| joox | proxy | https://openmusic.lol | not needed | secret | blocked | — | 529 | — | stay on proxy |
| kuwo | proxy | (none) | not needed | — | no-cors | 554 | 386 | -168 ms (-44%) | stay on proxy |
| suyin | direct | * | not needed | — | direct-ok | 626 | — | — | already direct |
| gdnetease | proxy | * | not needed | — | direct-ok | 628 | 519 | -109 ms (-21%) | CAN MOVE to browser-direct |
| kugou | proxy | (none) | not needed | — | no-cors | 258 | 815 | 557 ms (68%) | stay on proxy |
| migu | proxy | (none) | not needed | headers | blocked | 577 | 509 | -68 ms (-13%) | stay on proxy |
| fivesing | proxy | (none) | not needed | http-only | blocked | 308 | 465 | 157 ms (34%) | stay on proxy |
| jamendo | proxy | * | not needed | — | direct-ok | 326 | 378 | 52 ms (14%) | CAN MOVE to browser-direct |
| audius | proxy | * | not needed | — | direct-ok | 296 | 343 | 47 ms (14%) | CAN MOVE to browser-direct |
| archive | proxy | * | not needed | — | direct-ok | 324 | 418 | 94 ms (22%) | CAN MOVE to browser-direct |
| bilibili | proxy | (none) | not needed | signed | blocked | — | 1073 | — | stay on proxy |
| ccmixter | proxy | (none) | not needed | — | no-cors | 815 | 965 | 150 ms (16%) | stay on proxy |
| bandcamp | proxy | (none) | 404 (none) | — | no-cors | 195 | 211 | 16 ms (8%) | stay on proxy |
| ytmusic | proxy | (none) | 403 (none) | headers | blocked | — | 625 | — | stay on proxy |

A second run a few minutes earlier (3 samples, no cache-buster) gave the same verdict for every source.
The timings differed by up to ~270 ms (for example, netease direct took 612 ms in that run and 338 ms in this one).
So any saving under about 150 ms here is within noise.

### Notes per row

- **kugou** is the only source where direct is much faster (−557 ms). But it sends no CORS header, so a
  browser cannot read the response. Its proxy is slow because of the extra edge hop to a CN host.
- **archive**: the direct timing covers only `advancedsearch.php`. The proxy also makes one
  `metadata/<id>` call per item server-side, and is still only 94 ms slower. `archive.org/metadata` also sends
  `ACAO: *`. Going direct would turn that into N+1 calls from the browser.
- **joox**: the upstream echoes our origin in ACAO, but its token must never reach the client (T-01-04).
- **migu / 5sing**: ACAO is missing anyway. The declared blockers (a forged Referer; http-only causing
  mixed content) are a second wall on top of that.
- **kuwo audio resolver** (`musicapi.haitangw.net`, the `/api/kuwo/detail` chain) sends `ACAO: *`. But
  the chain's fallback and full-length checks run server-side, so it is not a candidate either.
- **Audio streams** are unaffected: `<audio>` does not need CORS to play. The proxied streams (bilibili,
  ccmixter, ytmusic web, audius, bandcamp) are proxied for Referer, signing or expiry reasons, not for CORS.

## Caveat: where this was measured

The probe ran from the board Mac (Calgary, CA). Users in HK/CN sit at a different distance from both the
Cloudflare edge and the CN upstreams, so the absolute numbers will differ. The CORS verdicts do not depend
on location: they are headers. To measure the speed from HK, run the same script from an HK machine:
`node scripts/cors-probe.mjs --samples 5`.

## What guards this

- `scripts/cors-probe.mjs` is the probe. It reports and never gates: exit code 0.
- `src/lib/health/cors-probe.test.ts` fails if a source is added to the registry without a probe row. It also
  fails if an adapter's search route moves between proxy and direct without updating the table's `today`
  column, and if the browser rules drift: a failed preflight, a non-matching ACAO, or a declared blocker
  must never be reported as movable.
  The route check runs each adapter's real `search()` and compares the URL it requests with the probe row.
  (Until 2026-12-28 it only searched the file text, so a route named in a comment could hide a move.)
  It also runs the real `probeSource()` on a fake network: Origin sent, preflight first when needed, ACAO read
  off the upstream (not our proxy), a new query per sample and a cold proxy cache.
- These tests run before every deploy: `src/lib/deploy-gate-wiring.test.ts` imports the file, and `pnpm test:gate`
  selects its `DEPLOY-GATE` names. Keep both the import and the names. (Until 2026-12-28 only the full suite ran them.)
- **Rule:** before moving a source between proxy and direct, rerun the probe, change the source's `today` value in
  `SOURCE_PROBES`, and record the new verdict and timing here. Do not move a source for speed alone:
  savings under about 150 ms are within noise.
