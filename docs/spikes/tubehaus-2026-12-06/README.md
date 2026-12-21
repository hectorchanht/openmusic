# TubeHaus spike + resolver tier — 2026-12-06

Board order `openmusic-tubehaus-resolver-2026-12-01` (Hector: "Open music should get music using it").
TubeHaus = `github.com/biolend83/tubehaus` (official repo only; v2.7.0, commit `eb9f964`), AGPL-3.0,
used **over HTTP only** — no TubeHaus code is in this repo.

## Phase 0 — spike (Mac32, tailnet-only)

Host: Mac32 (M1 Pro, 32 GB). TubeHaus run from the official source (`python3 server/tubehaus_server.py`,
stdlib-only; Docker is not installed on Mac32, the image runs the same file) bound to the Tailscale
address `100.67.23.125:3010` — not public. SABR helper (deno) on `127.0.0.1:3033`.

**Confound to keep in mind:** WARP is not installed, so TubeHaus reached YouTube **directly from Mac32's
residential IP**, while the current OpenMusic chain leaves from Cloudflare's egress IPs. Part of the
difference below is egress IP, not engine. A production TubeHaus host (Hector's hosting call) needs
WARP or a residential egress to keep these numbers.

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | `--doctor` | all required checks green (YouTube direct, search 20 results, video via VISIONOS, real stream bytes) | `doctor-3-2026-12-06.txt` |
| 2 | 10 everyday songs, `/api/v1/videos/:id?local=true` | 10/10 audio/mp4 itag 140 (~130 kbps), each **full file** downloaded over the tailnet address, byte count == `clen` | `spike-30.jsonl` (first 10 rows) |
| 2c | resolve latency | median **795 ms**, p90 1025 ms (30 songs) | `spike-30.jsonl` summary |
| 3 | SABR | instance with `HT_SABR=first`: 5/5 full files served from `/companion/sabr` (incl. 4 songs the live CF chain refused with LOGIN_REQUIRED / 403) | `spike-sabr-forced.jsonl` |
| 4 | 30 songs back to back | **TubeHaus 30/30 full files (0 % fail)** vs live OpenMusic edge VISIONOS chain **22/30 (26.7 % fail: 6× LOGIN_REQUIRED bot gate, 1× UNPLAYABLE made-for-kids, 1× googlevideo 403)** | `spike-30.jsonl` |
| 5 | resources | idle: 0 % CPU, ~245 MB RSS server + ~178 MB SABR helper; during the 30-song run avg < 1 % CPU, max RSS 249 MB — no pressure next to the board | `resources-*.txt` |

Off-device note: the playback check fetched the proxied stream through the tailnet interface from
Mac32 itself; ssh to another tailnet machine was refused by the session's permission layer.

Post-deploy re-run (same 30 songs, after this change went live with the tier unconfigured):
TubeHaus 30/30 again, live edge 26/30 (13.3 % fail, URL cache warm) — no regression from the
change (`spike-30-postdeploy.jsonl`).

Verdict: spike items 2 and 3 pass → integration done. The data supports TubeHaus **first** in the chain
(as the brief defaulted), with the egress confound above.

## Phase 1 — what shipped

- `src/lib/proxy/tubehaus.ts` — the ONE TubeHaus module: `?local=true` resolve (≤ 3 s budget),
  AAC pick (same rule as VISIONOS: itag 140, else best audio/mp4, never Opus, never video),
  `/companion/*`-on-the-configured-origin URL check (no open relay), health gate + breaker
  (probe `/api/p/health` in `waitUntil`, timeout/5xx/network marks the tier down 60 s per isolate and
  per PoP via the edge cache; recovery = the window ends and the next play tries again).
- Chain in `src/routes/api/ytmusic/stream/[videoId]/+server.ts`:
  downloaded copy (client, always first) → edge full-audio cache → **TubeHaus** → VISIONOS edge resolve
  (kept) → 503 → client Fallback Interlude + background retry (kept).
- Metrics: every answer carries `x-ytmusic-tier` (`cache` / `tubehaus` / `visionos-urlcache` /
  `visionos` / `none`) and `x-ytmusic-tubehaus` (why the tier was skipped), plus one structured log
  line `{"ev":"ytmusic-tier",…}` per request.
- Config table `src/lib/proxy/yt-clients.json` — every YouTube client name/version/device field;
  the edge route, the native resolver and the doctor read it. A YouTube move = config-only edit.
- Daily live doctor `scripts/yt-doctor.mjs` (+ pure `src/lib/services/yt-doctor.ts`): search,
  direct VISIONOS, TubeHaus and the live edge probed **leg by leg** with 2 MB of real bytes;
  GREEN / YELLOW (one foot gone) / RED (whole chain); yellow/red files a board ticket with the leg,
  sample and upstream error; a dead VISIONOS leg triggers the repair probe over `playerCandidates`.
- Schedules: the full leg-by-leg run on Mac32 (`~/Library/LaunchAgents/lol.openmusic.yt-doctor.plist`,
  09:17 daily, runs latest `main` from a detached worktree, files board tickets) and the
  production-chain legs in CI (`.github/workflows/yt-doctor.yml`, 07:41 UTC daily; VISIONOS-direct and
  TubeHaus skipped there). A failed live-edge sample is retried once after 3 s before it counts.
- TubeHaus server on Mac32: the launchd job
  `~/Library/LaunchAgents/lol.openmusic.tubehaus.plist` runs `/usr/bin/python3` on purpose
  (YELLOW 2026-12-21): a Homebrew Python upgrade moved `/opt/homebrew/bin/python3` to a new Cellar
  path the macOS Application Firewall did not list, so every inbound tailnet connection was dropped
  while the server looked healthy. The OS Python is signed, already allowed and never moved. When
  TubeHaus health does not answer, the doctor now inspects the host (listener, binary on disk,
  firewall list) and writes the `cause:` into the ticket.
- Drill (f): `player.clientVersion` set to `0.0.1` in a copy of the table → doctor YELLOW,
  `visionos dead (player HTTP 404)`, TubeHaus 3/3 still streaming, repair probe proposes the working
  row — `drill-f-ticket.txt`.

## Production — not switched on (Hector's call)

`TUBEHAUS_BASE_URL` / `TUBEHAUS_AUTH` are **not set** on the openmusic Pages project, so production
answers `x-ytmusic-tubehaus: unconfigured` and runs the VISIONOS chain exactly as before. Turning the
tier on needs a TubeHaus host Cloudflare can reach without opening it to the public:

- A. Mac32 + Cloudflare Tunnel + secret header — $0; home IP / power cut = tier down (breaker + VISIONOS cover it).
- B. Oracle Cloud free ARM VM — $0; needs Hector to open the account.
- C. Small VPS — ~US$4–15/mo; money = Hector's tap.

Public-load warning: SABR reads one watch page per new song; heavy public traffic risks Google's
"sorry" page and WARP rotation limits — the edge full-audio cache is required, and its hit rate is
visible as `x-ytmusic-tier: cache`.
