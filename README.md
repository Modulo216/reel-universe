# Reel Radar

Reel Radar is a LAN-only, TV-first Vue app for browsing an IPTorrents Recommended RSS feed and running category-scoped searches from an LG webOS TV.

## V1 behavior

- Loads the private Recommended Torrents download feed on launch.
- Refreshes Recommended results every five minutes while the app is visible.
- Searches a fixed set of movie and TV categories only after explicit submission.
- Keeps the IPTorrents feed URL and account parameters on the Pi.
- Exposes no torrent or credential-bearing URLs to the browser.
- Supports LG Magic Remote directional navigation, OK, and Back.
- Shows release details without starting a download.

## Next-phase notes

These are intentionally outside the frozen V1 scope:

- Add selectable, server-normalized filters for file size, resolution, video codec, audio codec, and potentially source type.
- On search results only, identify, highlight, and promote releases that are a strong fit for the current AV setup. Do not apply this treatment to the default Recommended feed.
- The initial AV-fit profile is an LG OLED77C4AUA (C4), a Sonos Arc Ultra 2, and a preference for releases under 10 GB. Final compatibility and ranking rules still need to be designed before implementation.
- Add a Pi-side Transmission RPC handoff without exposing feed or Transmission credentials to the TV.
- Explore a shared TV app shell for Reel Radar and Reel Relay while keeping both workflows independently maintainable.

## Layout

- `src/` — Vue TV interface
- `server/` — RSS proxy, parser, static server, and LAN access controls
- `scripts/` — native background start/stop and secret installation helpers
- `webos/` — installable hosted-app launcher source
- `config/` — private feed URL; ignored by Git
- `run/` — PID and logs; ignored by Git

## Pi setup

```bash
cd /storage/apps/reel-radar
npm install
npm run check
./scripts/install-feed-url.sh
./scripts/start.sh
```

Open `http://192.168.0.25:8788` from the local network.

## webOS launcher

The `webos/` directory is a hosted web app that redirects to the Pi. Package and install it with LG's current webOS CLI:

```bash
ares-package ./webos -o ./packages
ares-install -d <TV_DEVICE_NAME> ./packages/com.shadey216.reelradar_1.0.0_all.ipk
ares-launch -d <TV_DEVICE_NAME> com.shadey216.reelradar
```

The launcher targets the fixed Pi address `192.168.0.25:8788`.
