<p align="center">
  <img src="static/og.svg" alt="OpenMusic" width="640">
</p>

<h1 align="center">OpenMusic 🎧</h1>

**[繁體中文](README.md) | [English](README.en.md)**

<p align="center">OpenMusic — 免費音樂串流及下載，無廣告、免訂閱、免帳戶 · Web 及 Android</p>

<p align="center">
  <b>一個搜尋框，十二個音樂目錄，毋須來回切換分頁。</b><br>
  按一下歌曲即播放；鎖上手機，音樂照播。
</p>

<p align="center">
  <a href="https://openmusic.lol"><img alt="開啟 web app" src="https://img.shields.io/badge/web-openmusic.lol-8b5cf6?style=for-the-badge"></a>
  <a href="https://github.com/hectorchanht/openmusic/releases/latest/download/openmusic-main.apk"><img alt="下載 Android APK" src="https://img.shields.io/badge/android-download%20APK-3ddc84?style=for-the-badge&logo=android&logoColor=white"></a>
  <a href="LICENSE"><img alt="Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-555?style=for-the-badge"></a>
</p>

---

## ✨ 30 秒導覽

🔎 **一次搜尋所有來源。** NetEase、QQ、Kuwo、Kugou、Migu、JOOX、5sing、Jamendo、Audius、Internet Archive、Bilibili、Bandcamp 及 YouTube Music，
一次過搜尋。重複的歌曲會合併，並選用音質最佳的一份。

🏠 **知道甚麼正熱門的主頁。** Deezer 熱門歌曲、按類型及國家分類的 Last.fm shelf，
每個 shelf 背後均有「查看全部」頁面。可隨意重新排列。

▶️ **不會中斷的音樂。** 某個來源失效？它會靜靜改試另一個。下一首歌已在載入。
Up Next 會自動補上風格相近的歌曲。

🎤 **聽話的歌詞。** 同步、捲動，而且你一觸碰便會停下。
歌詞不對？另選一份。慢了一拍？微調一下，所有人都會得到修正。

🌏 **以你的語言閱讀。** 可翻譯歌名、歌手、歌詞及標籤，亦可各自譯成
不同語言。內建簡 ↔ 繁轉換。

💾 **隨身帶走。** 下載單曲或整張專輯，連同封面及歌詞標籤，
可離線播放。

🖼️ **眾人選出的封面。** 真正的封面圖先取自 Deezer，再取自 iTunes，然後是中國平台。
封面難看？投票換一張更好的。

💬 **聊聊這首歌。** 每首歌都有自己的留言區。

😴 **伴你入睡。** 睡眠計時器會柔和淡出。Android 支援鎖定畫面控制。

🗣️ **支援 17 種語言。** English、繁體中文、简体中文、日本語、한국어、Español、Français、Deutsch、Português、
Italiano、Русский、Türkçe、العربية、हिन्दी、Bahasa Indonesia、Tiếng Việt 及 ไทย。

## 🎼 音樂從何而來

| 來源 | 可找到甚麼 | 如何連接 |
|---|---|---|
| NetEase · QQ · Kuwo · Kugou · Migu · JOOX | 各大中國平台 | 非官方第三方 API |
| 溯音 · GD音乐台 | Kuwo 及 Netease 的第二條獨立管道（後端不同，目錄相同） | 非官方第三方 API |
| 5sing | 歌迷翻唱及伴奏 | 非官方 |
| Bilibili | 歌迷上載、現場片段、翻唱 | 非官方（只限搜尋） |
| Jamendo | Creative Commons 獨立音樂 | 開放目錄 |
| Internet Archive | 現場錄音、netlabel 發行、Creative Commons | 開放檔案庫 |
| Audius | 去中心化網絡上的獨立及電子音樂 | 開放網絡 |
| Bandcamp | 獨立／廠牌發行（mp3-128 串流） | 非官方 |
| YouTube Music | 各類都有一點 | 匿名，無需帳戶（且絕不用於下載） |

每個來源均可在 **設定 → 播放（Settings → Playback）** 開啟或關閉。

## 🛠️ 如何構建

```
           ┌──────────── your phone / browser ────────────┐
           │  SvelteKit app · one <audio> · library saved │
           └─────────┬───────────────────────┬────────────┘
       search, lyrics│                       │ the actual music
                     ▼                       ▼
        openmusic.lol/api/*            each source's CDN
     (Cloudflare Pages proxy)         (straight to you)
```

- **SvelteKit 2 + Svelte 5**，運行於 **Cloudflare Pages**。app 與其 `/api/*` proxy
  在同一個 build 內出貨。
- **只有 metadata 經過 proxy。** 音訊由每個來源的 CDN 直接串流。
  （Web 上的 YouTube Music 是唯一例外：在 edge 經 proxy 轉送。）
- **新增來源 = 兩個檔案 + 一個 import。** `src/lib/sources/` 內的 client adapter、`src/lib/proxy/` 內的
  proxy adapter，以及 `registry.ts` 的一行。其他地方一概不知道來源名稱。
- **Android** 是同一個 app，置於 **Capacitor** 外殼之內，與 `https://openmusic.lol/api/*` 通訊。

<details>
<summary><b>看看 <code>src/lib</code> 內部</b></summary>

- `services/`：fan-out 搜尋、去重及最佳配對、探索 shelf、封面鏈、
  翻譯、下載及標籤寫入（MP3 / M4A / FLAC）。
- `stores/`（Svelte 5 runes）：player（佇列、prefetch、睡眠計時器）、library、歷史紀錄及
  設定，全部儲存在瀏覽器。
- 留言、眾選封面及歌詞偏移存於一個小型 R2 bucket（`DIAG`）。發表留言
  須通過 Turnstile 檢查；封面投票及歌詞偏移設有 throttle。

</details>

## 🚀 自行運行

你需要 **Node 22** 及 **pnpm**。

```bash
pnpm install
pnpm dev          # start hacking
pnpm test         # Vitest
pnpm check        # strict TypeScript via svelte-check
pnpm health       # are the music sources still answering?
```

每個 checkout — 包括每個 git worktree — 都從**自己的** lockfile 安裝：
`pnpm install --frozen-lockfile`（開啟 script；`--ignore-scripts` 會令以 git 固定版本的
`@dawn-studio/zh-convert` 缺少已 build 的 `dist/`）。切勿 symlink 或借用另一個 checkout 的
`node_modules`：每次執行 Vitest 均先跑 preflight（`scripts/check-deps.mjs`，接入為 Vitest 的
`globalSetup`），若已安裝的 dep 與 `package.json` 或 `pnpm-lock.yaml` 不符，即以
`stale node_modules — run: pnpm install --frozen-lockfile` 停止。Vitest 亦可在 repo 內的巢狀 worktree
（`.claude/worktrees/<name>`）執行，不論外層 checkout 處於甚麼狀態；至於
`pnpm build`，請使用位於 repo 資料夾之外的 checkout。

<details>
<summary><b>更多指令</b></summary>

```bash
pnpm build        # production build → .svelte-kit/cloudflare
pnpm preview      # run that build locally (secrets go in .dev.vars)
```

</details>

<details>
<summary><b>📱 Build Android app</b></summary>

你需要 **JDK 21**（`brew install openjdk@21`，然後
`export JAVA_HOME=/opt/homebrew/opt/openjdk@21`）及 Android SDK
（`export ANDROID_HOME=$HOME/Library/Android/sdk`）。

```bash
pnpm apk    # static build → cap sync → assembleDebug
adb install -r --user 0 android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.openmusic.app/.MainActivity
```

- 在設有 Secure Folder 或雙重 app 的 Samsung 手機上，請保留 `--user 0`。
- APK 使用線上的 `/api/*`，因此若改動了 API，請先 deploy web app。
- 懶得自行 build？CI 在每次 push 到 `main` 時都會發佈新的 APK
  （[最新 release](https://github.com/hectorchanht/openmusic/releases/latest)）。

</details>

<details>
<summary><b>☁️ Deploy</b></summary>

Push 到 `main`，Cloudflare Pages 便會 deploy（project `openmusic`）。在 Pages dashboard 設定 `JOOX_TOKEN`（必需）
以及可選的 Last.fm 及翻譯 key。完整設定及手動後備方法
（`pnpm run deploy`）：[docs/DEPLOY.md](docs/DEPLOY.md)。

</details>

## 🙋 細則

- 各大中國平台及 5sing 均透過非官方 API 連接。它們隨時可能改變或
  變慢，有時確會如此。
- OpenMusic 不託管任何音訊。所有音樂均屬其歌手及平台所有。
- 翻譯只屬盡力而為。若翻譯失敗，會顯示原文。

## 💜 鳴謝

OpenMusic 始於 2026 年 6 月的一個念頭：*「如果 [musicsquare](https://github.com/CharlesPikachu/musicsquare)
有個更好的手機 UI，會怎樣？」* 後來一發不可收拾，最終從零重寫；不過
musicsquare 的 source adapter 為最初的中國來源指明了方向。
[musicdl](https://github.com/CharlesPikachu/musicdl) 則是來源清單及
多項 API 慣例的參考。多謝 CharlesPikachu！

本專案最初以公開 fork 形式構建，於 2026 年 10 月分拆為此獨立 repository。

YouTube Music 播放有賴 [yt-dlp](https://github.com/yt-dlp/yt-dlp) 對 YouTube
InnerTube client 的整理：哪些需要 PO token、哪些需要 JS player、哪一個在當月
可用。YouTube 每次改變規則，我們都先往那裡查看。多謝 yt-dlp 各位維護者！

以 [GSD](https://github.com/glamboyosa/gsd) 構建；roadmap 位於
[`.planning/`](.planning/)。

## 📄 License

Apache License 2.0。見 [LICENSE](LICENSE)。

## 聯絡

- hello@openmusic.lol
- support@openmusic.lol

## 授權條款

本軟件以 PolyForm Noncommercial License 1.0.0 授權 — 見 [LICENSE](LICENSE)。

將本軟件作商業或業務用途，須事先取得 Dawn Studio 的書面確認。
