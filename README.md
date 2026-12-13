<div align="center">
  <img src="./icons/icon-128.png" alt="CineSorte Sync" width="96" />

  # CineSorte Sync

  **Keep your streaming progress connected to CineSorte.**

  CineSorte Sync is a Microsoft Edge Manifest V3 extension that detects playback progress on supported streaming platforms and securely synchronizes it with the user's CineSorte account.

  [CineSorte](https://cinesorte.vercel.app/) · [Frontend repository](https://github.com/Brianlucca/cinesorte) · [Backend repository](https://github.com/Brianlucca/cinesorte-backend) · [Portfolio](https://brianlucca.vercel.app/)
</div>

## Overview

CineSorte Sync connects the streaming experience to CineSorte's **Continue watching** area. While a supported player is open, the extension identifies the title, episode when available, playback position, duration, completion state, and source URL. Progress is saved locally first and synchronized with the CineSorte API whenever the account connection is available.

The extension does not provide access to streaming content. It only observes playback metadata already available in the active browser player and turns it into a portable viewing history inside CineSorte.

## Supported services

- Netflix
- Prime Video and Amazon Video
- Disney+
- Max
- Globoplay
- Paramount+
- Apple TV+
- Crunchyroll
- YouCine Web

Provider integrations use dedicated collectors where platform behavior requires it and a resilient shared collector for compatible HTML5 players. The collector follows single-page navigation, player frames, Shadow DOM created after page load, Media Session metadata, structured metadata, and provider-specific player labels.

## Main features

- Automatic detection of supported streaming pages and active video players.
- Progress capture when playback starts, pauses, finishes, becomes hidden, or the page closes.
- Periodic checkpoints during playback, so progress survives browser or device crashes.
- Episode-change detection without requiring the page to reload.
- Smart continue-watching cards with artwork, episode details, remaining time, and direct streaming actions.
- Manual title and episode corrections that are remembered for later captures.
- A next-episode action that uses the streaming service's native control when available.
- Quick ratings saved directly to CineSorte after completed supported titles.
- Direct saving to any CineSorte list from the continue-watching cards.
- Contextual reminders when a title from My List is available on the active streaming service.
- Local-first history that remains available during temporary API outages.
- Secure synchronization with the CineSorte Backend.
- A popup with recent titles, playback percentage, provider, and direct continuation links.
- Quick access to CineSorte reviews after a title reaches its completion threshold.
- Per-provider enable and disable controls.
- Optional in-page status notifications.
- Manual refresh when a player needs to be detected again.
- Context-menu actions to open CineSorte, ignore a title, or mark it as completed.
- Account and session diagnostics directly in the extension popup.

## Secure account pairing

The extension does not receive or store the user's CineSorte password. Connection starts on the official CineSorte website, which issues a short-lived pairing code to the installed extension. The backend exchanges that code for a dedicated, revocable device token scoped only to the extension features: playback progress, the user's own lists, quick ratings, and library reminders.

The token can be validated, disconnected from the extension, or revoked from the CineSorte account security area. Invalid and expired sessions are removed automatically from local extension settings.

## Privacy model

CineSorte Sync is designed to collect only the information required for playback continuity:

- Streaming provider
- Content title and provider identifier
- Season and episode numbers when detected
- Current position and total duration
- Playback and completion state
- Content page URL
- Capture and synchronization timestamps

The extension does **not** collect streaming passwords, authentication cookies, private messages, financial information, browsing history outside supported services, or precise location data. Each provider can be disabled independently, notifications are optional, and local progress can be erased from the popup.

## How synchronization works

```text
Supported streaming player
          │
          ▼
Page collector reads playback metadata
          │
          ▼
Isolated content bridge validates and forwards progress
          │
          ▼
Background service worker stores a local copy
          │
          ├── Offline or disconnected ──► Local history remains available
          │
          ▼
CineSorte API receives progress through a revocable device token
          │
          ▼
Continue watching is updated in the CineSorte account
```

## Architecture

The extension is built for Microsoft Edge using the Chromium-compatible Manifest V3 extension platform and does not require a build step or third-party runtime dependencies.

```text
src/
├── background.js              Service worker, storage, pairing, and API sync
├── content/
│   ├── prime-video.js         Prime Video isolated-world bridge
│   ├── prime-video-main.js    Prime Video page-world collector
│   ├── universal-bridge.js    Shared isolated-world bridge
│   ├── universal-main.js      Shared page-world HTML5 player collector
│   └── toast.js               In-page synchronization feedback
└── popup/
    ├── popup.html             Extension interface
    ├── popup.css              Popup presentation
    └── popup.js               History, settings, diagnostics, and actions
```

The page-world collectors access player metadata where required. They communicate through narrowly scoped window messages with isolated extension bridges, which then forward normalized progress to the background service worker. The service worker validates the provider against the real top-level tab URL before storing or synchronizing data. It owns persistent local state, API communication, provider preferences, badges, context menus, and account pairing.

## Technology

- Microsoft Edge Extensions Manifest V3
- JavaScript
- HTML and CSS
- Microsoft Edge Storage, Tabs, Scripting, Context Menus, and Runtime APIs
- Content scripts in isolated and main execution worlds
- REST synchronization with the CineSorte Backend

## Project status

CineSorte Sync is under active development. Version **2.20.0** currently supports the listed providers and the production CineSorte pairing flow. Streaming platforms can change their player markup and behavior without notice, so provider collectors are maintained as the services evolve.

<div align="center">
  Built by <a href="https://brianlucca.vercel.app/">Brian Lucca</a>
</div>
