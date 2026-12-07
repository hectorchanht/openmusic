# OpenMusic yt-doctor YELLOW — 2026-12-07

**YELLOW — dead leg: visionos — playback still covered by tubehaus, but one foot is gone**

Run at 2026-12-07T01:37:58.060Z by scripts/yt-doctor.mjs (OpenMusic daily live doctor, NO SILENT BREAKAGE).

## Legs
### search — ok
- ok   q=陳奕迅 322 ms
### visionos — dead
- note: client VISIONOS 0.0.1 from yt-clients-broken.json
- FAIL JGwWNGJdvx8 250 ms — `player HTTP 404`
- FAIL bWxHgHLJlYw 66 ms — `player HTTP 404`
- FAIL kJQP7kiw5Fk 52 ms — `player HTTP 404`
### tubehaus — ok
- note: health 200 ok=true version=2.7.0 warp=false
- ok   JGwWNGJdvx8 via plain 2100820 B 2435 ms
- ok   bWxHgHLJlYw via plain 2099592 B 1310 ms
- ok   kJQP7kiw5Fk via plain 2098364 B 2501 ms
### edge — ok
- ok   JGwWNGJdvx8 2097152 B 789 ms
- ok   bWxHgHLJlYw 2097152 B 816 ms
- ok   kJQP7kiw5Fk 2097152 B 553 ms

## What to do
The repair probe found a client row that streams. Config-only fix: set `player` in `src/lib/proxy/yt-clients.json` to the row below, run `node scripts/yt-doctor.mjs --no-ticket`, and count it fixed only when the doctor re-check is GREEN (Assurance: a claim is not a check).

```json
{
	"clientName": "VISIONOS",
	"clientVersion": "1.02",
	"deviceMake": "Apple",
	"deviceModel": "RealityDevice17,1",
	"osName": "visionOS",
	"osVersion": "26.5.23O471",
	"userAgent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
}
```

Repair probe:
- ok   VISIONOS 1.02
