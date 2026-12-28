<img src="webos/play-orbit-large.png" alt="Reel Universe Play Orbit icon" width="104" height="104">

# Reel Universe

[![Checks](https://github.com/Modulo216/reel-universe/actions/workflows/check.yml/badge.svg?branch=main&event=push)](https://github.com/Modulo216/reel-universe/actions/workflows/check.yml)
[![Latest release](https://img.shields.io/github/v/release/Modulo216/reel-universe)](https://github.com/Modulo216/reel-universe/releases/latest)

A self-hosted media dashboard for discovering releases, managing Transmission downloads, and opening movies in Plex. It runs on Raspberry Pi and other Linux hosts, with an optional LG webOS launcher.

## Views

The screenshots use fictional titles and cover art.

### Radar

Radar is the default landing experience. It loads the private Recommended feed, refreshes it every five minutes while visible, supports category-scoped movie and TV searches, and can send a selected release directly to Transmission. Searches rank by title and year, then AV fit. Reel Certified picks appear first on title-only searches. When a search specifies a year, results from that year keep their priority. The Recommended feed keeps its original order.

![Reel Radar search results with movie posters and the three Reel Certified picks](docs/screenshots/radar.webp)

### Relay

Relay manages completed downloads and hard-links selected or automatically verified files into `/storage/movies`. Removing a torrent and its download data preserves any movie links.

![Reel Relay showing an active download, promotion controls, and the Reel Cleared section](docs/screenshots/relay.webp)

### Library

Library shows completed videos that Transmission is currently seeding, newest first. It displays ffprobe details and the Reel Verified watermark. You can open a promoted movie in Plex Web once Plex indexes it.

![Reel Library poster cards with video and audio details and Reel Verified watermarks](docs/screenshots/library.webp)

**Reel Verified** requires 1080p–4K, HEVC or AV1, 10/12-bit, E-AC-3, 5.1+, a file size of 10 GB or less, and no compatibility warnings. TrueHD is flagged for playback review.

The standalone Reel Radar V1 MVP remains available at Git tag `v1.0.0`.

## Security and safety

- IPTorrents account parameters, private download URLs, the Plex token, and Transmission RPC access remain on the server.
- Radar downloads private torrent metadata on the server and sends it to Transmission without exposing the credential-bearing source URL to the browser.
- HTTP access is restricted to loopback and RFC 1918 LAN clients.
- Relay requires the configured filesystem UUID, validates source paths beneath the completed download folder, and never overwrites an existing movie.
- Torrent removal is limited to completed downloads inside that folder. Promoted links in the movie folder remain available to Plex.
- Relay accepts only `.mkv`, `.mp4`, and `.avi` files over 300 MiB and uses hard links so Transmission can continue seeding without duplicate storage.
- Promotion requests require a same-origin CSRF token.
- Library playback rechecks the selected torrent and movie path on the server.

## Layout

- `src/views/` — Radar, Relay, and Library interfaces
- `src/components/` — shared interface components
- `server/av-fit.ts` — title-based Reel Certified analysis and search ranking
- `server/feed.ts` — RSS validation, search URL construction, and parsing
- `server/media-verification.ts` — cached ffprobe analysis for Reel Verified badges
- `server/radar-transmission.ts` — private torrent download and Transmission handoff
- `server/relay.ts` — Transmission, Plex, and hard-link promotion integration
- `server/http-server.ts` — unified API, static server, and LAN access controls
- `shared/api.ts` — public API response types shared by the server and client
- `scripts/` — server setup, start/stop, and deployment scripts
- `certs/` contains the bundled LG webOS certificate.
- `config/` contains the tracked `reel.env.example` template and ignored local settings and credentials.
- `run/` contains the PID, logs, and staged deployment history. Git ignores it.

## Server setup

Put the Reel Universe source on your Linux host. Install Node.js 24 or later, ffmpeg, `curl`, and `findmnt` from `util-linux` for storage checks. Node runs the TypeScript server and setup commands directly.

- Mount the media drive at `/storage` and create `/storage/torrents/complete` and `/storage/movies` on that drive. If you mount it elsewhere, set `REEL_STORAGE_ROOT` before the first setup. Give the Reel Universe account write access to both folders and permission to hard-link files created by Transmission.
- Start Transmission and set its completed downloads directory to the same path Reel Universe uses. Reel Universe defaults to `http://127.0.0.1:9091/transmission/rpc` and expects the local RPC endpoint to accept its requests without a username or password. Keep that endpoint on loopback. [Transmission RPC settings](https://github.com/transmission/transmission/blob/main/docs/Editing-Configuration-Files.md)
- Start Plex Media Server and add the movie folder to a Movies library. Plex must be able to read the movies and report the same file paths Reel Universe sees. This matters when mapping paths into a container. Enable automatic library scans or scan the library manually after promoting files. [Plex library settings](https://support.plex.tv/articles/200289526-library/)

Run these commands from the project directory as the account that will run Reel Universe.

```bash
npm ci
npm run setup
```

Setup uses `config/reel.env.example` to create `config/reel.env` when it is missing. It can show `CHECK` on the first run while you are still adding credentials. On a fresh install it records the mounted drive's UUID and detects the host's LAN address if there is only one candidate. If the drive was unmounted on the first run, set `REEL_STORAGE_UUID` after mounting it. Use `findmnt -n -M /storage -o UUID` with your configured mount point. If the address is unclear, set `REEL_PUBLIC_HOST` or `REEL_PUBLIC_URL` to an address your browser can reach.

Create these credential files manually in `config/` on the server. Save a single line per file and set each file's mode to `600`.

| File | Value |
| --- | --- |
| `config/iptorrents-feed-url` | Required. The full IPTorrents **Recommended Torrents download RSS URL**. |
| `config/plex-token` | Required. Your Plex authentication token. [Plex authentication token guide](https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/) |
| `config/tmdb-read-token` | Optional. Your TMDB **API Read Access Token** for [Radar poster artwork](#radar-poster-artwork). |

To use different paths, set `FEED_CONFIG_PATH`, `PLEX_TOKEN_FILE`, or `TMDB_TOKEN_FILE` in `config/reel.env`.

Rerun `npm run setup` and resolve any remaining `CHECK` messages. Setup checks the feed URL and credential file permissions. It uses the Plex token to verify that a library includes the configured movie folder. Rerunning preserves existing config and credentials. `npm run setup -- --check` validates the settings without creating the env file.

```bash
npm run build
./scripts/start.sh
```

Open the printed app URL in a browser on the same LAN and confirm Radar loads the feed and Relay connects to Transmission. Run `./scripts/start.sh` again after a server reboot unless you've configured a boot service. Set `NODE_BINARY` if Node is installed outside `~/.local/bin` and your `PATH`.

Use `config/reel.env` for host, port, service URLs, and storage paths. Shell variables override matching entries. The completed download directory is shared by Radar and Relay. Setup verifies that Relay can create a hard link between the configured folders using temporary files. Relay itself handles promotion from inside the app.

Reel Cleared defaults to fully promoted torrents that have seeded for 14 days or reached ratio 1.0. Use `REEL_CLEAR_SEED_DAYS` and `REEL_CLEAR_RATIO` in `config/reel.env` to override the thresholds. Existing `config/reel-clear-seed-days` and `config/reel-clear-ratio` files remain effective for thresholds that are unset.

For optional LG TV setup, see the [webOS guide](docs/webos.md).

## Radar poster artwork

To enable posters, copy your TMDB **API Read Access Token** and save it on its own line in `config/tmdb-read-token` on the server. Set the file mode to `600`. [TMDB account API settings](https://www.themoviedb.org/settings/api)

Radar loads posters as search cards scroll into view. Titles need an identifiable release year, or first-air year for series. Missing or ambiguous matches show a placeholder. Reel Universe serves the artwork, and the TMDB request carries only the cleaned title and year.

## Back up and restore

Keep an encrypted copy off the server and media drive. Preserve ownership and file modes, including mode `600` for credential and pairing files. Stop Plex and Transmission while copying their state for a consistent backup. Record the media mount and service account so you can restore the same paths and permissions. The paths below are examples for a Linux install.

| Path | What it preserves |
| --- | --- |
| `config/` in the Reel Universe checkout | All private Reel Universe settings, including `reel.env`, `iptorrents-feed-url`, `tmdb-read-token`, `plex-token`, and any TV settings and pairing keys. Include any credential files referenced outside `config/`. |
| `~/.config/transmission-daemon/` for the Transmission account, or its configured directory | The active Transmission settings (`settings.json`), torrent metadata (`torrents/`), and resume data (`resume/`). [Transmission configuration files](https://github.com/transmission/transmission/blob/main/docs/Configuration-Files.md) |
| `/var/lib/plexmediaserver/Library/Application Support/Plex Media Server/` | Plex server settings, library database, metadata, and watch state. [Plex backup guide](https://support.plex.tv/articles/201539237-backing-up-plex-media-server-data/) |
| `/storage/movies/` and `/storage/torrents/` | Movies and download data for recovery from a media drive failure. Copy both in the same operation with a tool that preserves hard links, such as `rsync -aH`. |

### Restore on a replacement host

1. Use [Server setup](#server-setup) for the prerequisite software. Mount the media drive at the configured path and restore the media and download data if needed.
2. With Plex and Transmission stopped, restore their data directories. Start both services using their restored settings. Use Transmission's restored configuration directory and preserve the Plex Movies library's original paths.
3. Restore the Reel Universe checkout and its `config/` directory before running setup. The default Plex token path is `config/plex-token`. For a token from an older backup, restore it there with mode `600` and set `PLEX_TOKEN_FILE=config/plex-token` in `config/reel.env`. If the drive changed, update `REEL_STORAGE_UUID`. If the server address changed, update `REEL_PUBLIC_HOST` or `REEL_PUBLIC_URL`.
4. From the project directory, run `npm ci`, `npm run setup -- --check`, `npm run build`, and `./scripts/start.sh`. Confirm Radar can load the feed, Relay sees the existing torrents, and Library can open an indexed movie in Plex Web.

## Deploy to the server

**Optional for developers.** Use this workflow when you want to ship local code changes to an existing Reel Universe server. For a fresh checkout, [Server setup](#server-setup) covers everything needed to get the app running.

Complete server setup and start Reel Universe once before using staged deployments. The server needs `rsync`, `flock` from `util-linux`, and SSH key access for the Reel Universe account. Run `npm ci` in the development checkout on a computer with Node.js, Bash, `rsync`, `ssh`, and `curl`. Set `REEL_DEPLOY_HOST` to the SSH user and hostname in that checkout's `config/reel.env` or pass it in the shell as shown below.

```bash
REEL_DEPLOY_HOST=media-user@media-host.local npm run deploy
```

The server keeps serving the current release while the new build transfers into `run/deploy.*`. After validation, it stops Reel Universe, saves the previous release in that directory, and starts the new one. The server restores the previous release if activation or its local health check fails. Check `activation.log` in the deployment directory if the SSH connection drops during activation.

The deployment updates `config/reel.env.example` and preserves the server's private configuration, `run/`, `node_modules/`, and packaged webOS apps. Before upgrading from v4.1.0, ensure the server has Zod from the new release's lockfile. Activation checks dependency versions before stopping the service. The previous release restarts with the same `node_modules/`, so keep its runtime dependencies available through the cutover.

`REEL_DEPLOY_DIR` defaults to `/storage/apps/reel-universe`. Set `REEL_HEALTH_URL` if the deploy client needs a different URL for the health check.
