# Reel Universe

Reel Universe is a LAN-only, TV-first Vue app that combines Reel Radar discovery with Reel Relay's completed-download promotion workflow on an LG webOS TV.

## Views

- **Radar** is the default landing experience. It loads the private Recommended feed, refreshes it every five minutes while visible, supports category-scoped movie and TV searches, and can send a selected release directly to Transmission. Search results promote up to three title-detected AV matches as Reel Certified; the Recommended feed is never ranked.
- **Relay** manages completed downloads and hard-links selected or automatically verified files into `/storage/movies`. Removing a torrent and its download data preserves any movie links.
- **Library** shows completed videos that Transmission is currently seeding, newest first. It displays ffprobe details and the Reel Verified watermark. A promoted file can play on the LG TV as soon as Plex indexes it.
- **Reel Verified** is deliberately selective: a file must be 1080p–4K, HEVC or AV1, 10/12-bit, E-AC-3, 5.1+, no larger than 10 GB, and free of compatibility warnings. TrueHD is flagged for review because the LG C4 native Plex app transcodes it instead of passing it through; playable files that miss the premium bar remain unbadged.
- The green, blue, and amber views share a remote-friendly `Radar | Relay | Library` switcher.
- Back closes the active modal first, returns from Relay or Library to Radar, and exits only from Radar's root view.

The standalone Reel Radar V1 MVP remains available at Git tag `v1.0.0`.

## Security and safety

- IPTorrents account parameters, private download URLs, the Plex token, and Transmission RPC access remain on the Pi.
- Radar downloads private torrent metadata on the Pi and sends it to Transmission without exposing the credential-bearing source URL to the TV.
- HTTP access is restricted to loopback and RFC 1918 LAN clients.
- Relay requires the expected `/storage` filesystem, validates source paths beneath `/storage/torrents/complete`, and never overwrites an existing movie.
- Torrent removal is limited to completed downloads under `/storage/torrents/complete`; promoted hard links under `/storage/movies` are never targeted.
- Relay accepts only `.mkv`, `.mp4`, and `.avi` files over 300 MiB and uses hard links so Transmission can continue seeding without duplicate storage.
- Promotion requests require a same-origin CSRF token.
- Library playback rechecks the selected torrent and movie path on the Pi. SSAP uses the TV certificate in `server/lg-tv-ssap.pem`, which can be overridden with `LG_SSAP_CERT_FILE`.

## Next-phase notes

These are intentionally outside the frozen V1 scope:

- Add selectable, server-normalized filters for file size, resolution, video codec, audio codec, and potentially source type.

## Layout

- `src/views/` — independently themed Radar and Relay interfaces
- `src/components/` — shared TV navigation
- `server/av-fit.js` — title-based Reel Certified analysis and search ranking
- `server/feed.js` — RSS validation, search URL construction, and parsing
- `server/media-verification.js` — cached ffprobe analysis for Reel Verified badges
- `server/radar-transmission.js` — private torrent download and Transmission handoff
- `server/relay.js` — Transmission, Plex, and hard-link promotion integration
- `server/index.js` — unified API, static server, and LAN access controls
- `scripts/` — native background start/stop and secret installation helpers
- `webos/` — installable hosted-app launcher source
- `config/` — private feed URL; ignored by Git
- `run/` — PID and logs; ignored by Git

## Pi setup

```bash
cd /storage/apps/reel-universe
npm install
npm run check
./scripts/install-feed-url.sh
./scripts/start.sh
```

Open `http://192.168.0.25:8788` from the local network.

## Deploy from the Mac

Build, test, sync both frontend and backend files, restart the Pi service, and verify its health with one command:

```bash
npm run deploy
```

The deployment preserves the Pi's `config/`, `run/`, `node_modules/`, and packaged webOS apps. Override the defaults with `REEL_DEPLOY_HOST`, `REEL_DEPLOY_DIR`, or `REEL_HEALTH_URL` when needed.

Before the first Reel Library deploy on an existing Pi, install its server dependency from the deployed project directory with `npm install --no-save --ignore-scripts ws@8.23.4`. Then run the normal deployment from the Mac.

Reel Cleared defaults to fully promoted torrents that have seeded for 14 days or reached ratio 1.0. Optional persistent overrides can be placed on the Pi in `config/reel-clear-seed-days` and `config/reel-clear-ratio`; deployment preserves both files. The equivalent runtime variables are `REEL_CLEAR_SEED_DAYS` and `REEL_CLEAR_RATIO`.

## webOS launcher

The `webos/` directory is a hosted web app that redirects to the Pi. Package and install it with LG's current webOS CLI:

```bash
ares-package ./webos -o ./packages
ares-install -d <TV_DEVICE_NAME> ./packages/com.shadey216.reelradar_3.0.0_all.ipk
ares-launch -d <TV_DEVICE_NAME> com.shadey216.reelradar
```

The launcher targets the fixed Pi address `192.168.0.25:8788`.
