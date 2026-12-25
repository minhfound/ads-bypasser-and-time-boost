# made by minhfound

Chrome / Edge (Manifest V3) extension for browser game portals. Two things:

- **Ad-reward bypass** — fakes the portal ad SDK callbacks so rewarded ads, interstitials and commercial breaks grant instantly instead of playing.
- **Time travel** — shifts the page clock forward so in-game daily reset timers and daily claims roll over.

Version: **1.4.2**

## Features

| Feature | What it does |
| --- | --- |
| Ad-reward bypass | Stubs rewarded / commercial ads for Poki, CrazyGames, GameDistribution and Y8. |
| Time travel | Shifts the page clock to the next local noon + 5s + 2 days (plus boost). |
| Day boost | Extra fake days on top of the base clock (`0` = base). Shown only while Time travel is on. `−` / `+` step one day at a time. |
| RESET DAILY NOW | Clears daily-looking keys, rewrites IndexedDB / `/idbfs` save data (strips daily fields, rewinds timestamps by 7 days), advances the fake calendar by 2 days, then reloads the tab. |
| DIAGNOSE | Per-frame readout: which frame has the hooks, the page clock, storage keys, `/idbfs` records with text / hex previews, `dateCalls` counter, current `dayBoost`. |

## Install

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this folder (`portal-toolkit-extension`).
4. Pin the **made by minhfound** icon from the extensions menu.

Requires Chrome / Edge 111+ (`world: "MAIN"` content scripts).

## Usage

**Ad-reward bypass** — flip the toggle on. The tab reloads so the SDK gets patched before the game loads.

**Time travel** — flip the toggle on. The clock jumps to next local noon + 5s + 2 days, so daily claims and daily timers see a fresh cycle.

**Day boost** — appears under Time travel while it is on. Set how many extra days to add to the fake clock. Each change seeds the new boost into the page and reloads the tab. Set it to `0` to return to the base clock.

**RESET DAILY NOW** — press when the daily offer still says Claimed:

1. Deletes daily/claim/offer/streak/cooldown/... keys from `localStorage`, `sessionStorage`, cookies and IndexedDB.
2. For Unity WebGL `/idbfs` records (`{timestamp, mode, contents}`): strips daily fields from objects, rewinds date strings and binary timestamps (epoch ms / sec, Y2K / Cocoa epochs, .NET ticks, `DateTime.ToBinary()`, day counters) by 7 days.
3. Advances `dayBoost` by 2 days so every press lands in a new noon-to-noon cycle even if the save flag cannot be wiped.
4. Reloads the tab.

**DIAGNOSE** — prints what each frame sees. Useful when a game still reports Claimed: check `hook: yes ... dateCalls=...`, the storage key list, and the `/idbfs` record previews.

## How it works

- `content/bridge.js` (isolated world, `document_start`, all frames) reads `chrome.storage.local` and posts `{ __spiritCfg: { ads, daily, dayBoost } }` to the page.
- `content/main.js` (MAIN world, `document_start`, all frames):
  - wraps `window.Date` in a Proxy so `new Date()`, `Date.now()` and `Date()` return real time + offset;
  - stubs `PokiSDK`, `CrazyGames.SDK.ad`, `gdsdk` ad methods while leaving CrazyGames `SDK.init` / `sdk.game` real;
  - wraps `Storage.prototype.getItem` and `CrazyGames.SDK.data.getItem` so daily-looking keys read as unset and daily fields are stripped from JSON saves;
  - blocks popup ad hosts and removes ad iframes / overlays using an exact-token allowlist.
- `popup.js` holds two self-contained functions injected via `chrome.scripting.executeScript` (`world: "MAIN"`, all frames): `resetDailyInPage` (the reset) and `diagnosePage` (the readout).
- The fake clock lands just past **local noon** because some Unity WebGL games reset their daily cycle at 12:00 rather than midnight (e.g. `unmatched-ego-2`).
- `dayBoost` is seeded into `sessionStorage.__spiritBoost` before reload so the boosted clock is live at `document_start`, before the page's first script runs.

## Project layout

```
portal-toolkit-extension/
├── manifest.json        MV3 manifest (name: made by minhfound)
├── popup.html           popup markup
├── popup.css            popup styles
├── popup.js             toggles, Day boost stepper, reset + diagnose injectors
├── content/
│   ├── bridge.js        settings bridge (isolated world)
│   └── main.js          ad stubs + time travel + storage hooks (MAIN world)
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

## Notes

- Domain matches: `*.crazygames.com`, `*.crazygames.dev`, `*.poki.com`, `*.poki.io`, `*.gamedistribution.com`, `*.y8.com`.
- `UnityCache` and other non-idbfs IndexedDB stores are never binary-patched (only daily-named fields/keys are handled), so cached assets are not corrupted.
- If a game still says Claimed after a reset + a 2-day jump, the claim is being enforced server-side / by account cloud data; no client-side clock or save edit can flip that.
