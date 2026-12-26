# Reel Universe

Reel Universe is a LAN-only, TV-first Vue app that combines Reel Radar discovery with Reel Relay's completed-download promotion workflow on an LG webOS TV.

## Views

- **Radar** is the default landing experience. It loads the private Recommended feed, refreshes it every five minutes while visible, supports category-scoped movie and TV searches, and can send a selected release directly to Transmission. Searches rank by title and year, then AV fit. Reel Certified picks appear first on title-only searches. When a search specifies a year, results from that year keep their priority. The Recommended feed keeps its original order.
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
- Library playback rechecks the selected torrent and movie path on the Pi. The Pi identifies the requesting TV using its LAN hardware address and checks the LG SSAP certificate. Override the certificate with `LG_SSAP_CERT_FILE` if needed.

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

Put the Reel Universe source on the Pi. Install Node.js 24 or later, ffmpeg, and `curl`. A minimal Linux install also needs `findmnt` for storage checks and `ip` from `iproute2` for TV playback discovery.

- Mount the media drive at `/storage` and create `/storage/torrents/complete` and `/storage/movies` on that drive. If you mount it elsewhere, set `REEL_STORAGE_ROOT` before the first setup. Give the Reel Universe account write access to both folders and permission to hard-link files created by Transmission.
- Start Transmission and set its completed downloads directory to the same path Reel Universe uses. Reel Universe defaults to `http://127.0.0.1:9091/transmission/rpc` and expects the Pi-local RPC endpoint to accept its requests without a username or password. Keep that endpoint on loopback. [Transmission RPC settings](https://github.com/transmission/transmission/blob/main/docs/Editing-Configuration-Files.md)
- Start Plex Media Server and add the movie folder to a Movies library. Plex must be able to read the movies and report the same file paths Reel Universe sees. This matters when mapping paths into a container. Enable automatic library scans or scan the library manually after promoting files. [Plex library settings](https://support.plex.tv/articles/200289526-library/)

Run these commands from the project directory as the account that will run Reel Universe.

```bash
npm ci
npm run setup
```

Setup creates `config/reel.env` only when it is missing. On a fresh install it records the mounted drive's UUID and detects the Pi's LAN address if there is only one candidate. If the drive was unmounted on the first run, set `REEL_STORAGE_UUID` after mounting it. Use `findmnt -n -M /storage -o UUID` with your configured mount point. If the address is unclear, set `REEL_PUBLIC_HOST` or `REEL_PUBLIC_URL` to an address your Mac and TV can reach.

Run `./scripts/install-feed-url.sh` and paste your IPTorrents **Recommended Torrents download RSS URL** at the prompt. Save your Plex token on its own line in `config/plex-token` with file mode `600`, or use the path you set in `PLEX_TOKEN_FILE`. Plex's token guide links to app authentication for ongoing use. Setup preserves existing token paths and storage UUIDs. [Plex authentication token guide](https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/)

Rerun `npm run setup` and resolve any remaining `CHECK` messages. Setup uses the saved Plex token to check library access. The TMDB token is optional for Radar poster art. Rerunning preserves existing config and credentials. `npm run setup -- --check` validates the settings without creating the env file.

```bash
npm run build
./scripts/start.sh
```

Open the printed app URL on your Mac or another device on the same LAN and confirm Radar loads the feed and Relay connects to Transmission. Run `./scripts/start.sh` again after a Pi reboot unless you've configured a boot service. Set `NODE_BINARY` if Node is installed outside `~/.local/bin` and your `PATH`.

For TV use, install the [webOS launcher](#webos-launcher), then [enable Play in Plex](#enable-play-in-plex-on-the-lg-tv).

Use `config/reel.env` for host, port, service URLs, storage paths, and Reel Cleared thresholds. Shell variables override matching entries. The completed download directory is shared by Radar and Relay. Setup verifies that Relay can create a hard link between the configured folders using temporary files. Relay itself handles promotion from inside the app.

## Back up and restore the Pi

Keep an encrypted copy off the Pi and off the media drive. Preserve ownership and file modes, including mode `600` for credential and pairing files. Stop Plex and Transmission while copying their state for a consistent backup.

| Path on this Pi | What it preserves |
| --- | --- |
| `/storage/apps/reel-universe/config/` | All private Reel Universe settings, including `reel.env`, `iptorrents-feed-url`, `tmdb-read-token`, `plex-token`, `playback-tvs.json`, and both LG playback pairing keys (`playback-c4.key` and `playback-gx.key`). |
| `/home/shadey216/.config/transmission-daemon/` | The active Transmission settings (`settings.json`), torrent metadata (`torrents/`), and resume data (`resume/`). [Transmission configuration files](https://github.com/transmission/transmission/blob/main/docs/Configuration-Files.md) |
| `/var/lib/plexmediaserver/Library/Application Support/Plex Media Server/` | Plex server settings, library database, metadata, and watch state. [Plex backup guide](https://support.plex.tv/articles/201539237-backing-up-plex-media-server-data/) |
| `/storage/movies/` and `/storage/torrents/` | Movies and download data for recovery from a media drive failure. Copy both in the same operation with a tool that preserves hard links, such as `rsync -aH`. |

### Restore on a replacement Pi

1. Use [Pi setup](#pi-setup) for the prerequisite software. Mount the media drive at `/storage` and restore the media and download data if needed.
2. With Plex and Transmission stopped, restore their data directories. Then start both services. Run Transmission with `/home/shadey216/.config/transmission-daemon/` as its configuration directory so it picks up the saved settings and seeding state. Preserve the Plex Movies library's original paths.
3. Put the Reel Universe checkout at `/storage/apps/reel-universe/` and restore its `config/` directory before running setup. The Plex token belongs at `/storage/apps/reel-universe/config/plex-token`, with `PLEX_TOKEN_FILE=config/plex-token` in `config/reel.env`. If an older backup has the token under `~/.config/reel-relay/plex-token`, restore it into `config/` with mode `600`. If the drive changed, update `REEL_STORAGE_UUID`. If the Pi's address changed, update `REEL_PUBLIC_HOST` or `REEL_PUBLIC_URL`.
4. From the project directory, run `npm ci`, `npm run setup -- --check`, `npm run build`, and `./scripts/start.sh`. Confirm Radar can load the feed, Relay sees the existing torrents, and Play in Plex works on each TV.
5. If the app URL changed, follow [webOS launcher](#webos-launcher) to rebuild the `.ipk` and reinstall it on the TVs. The Mac's LG CLI device registration stays on the Mac.

## Deploy from the Mac

Build, test, sync both frontend and backend files, restart the Pi service, and verify its health with one command:

```bash
npm run deploy
```

The Pi keeps serving the current release while the new build transfers into `run/deploy.*`. After validation, it stops Reel Universe, saves the previous release in that directory, and starts the new one. The Pi restores the previous release if activation or its local health check fails. Check `activation.log` in the deployment directory if the Mac disconnects during activation.

The deployment preserves the Pi's `config/`, `run/`, `node_modules/`, and packaged webOS apps. Install any changed runtime dependencies on the Pi before deploying. Override the defaults with `REEL_DEPLOY_HOST`, `REEL_DEPLOY_DIR`, or `REEL_HEALTH_URL` when needed.

Before the first Reel Library deploy on an existing Pi, install its server dependency from the deployed project directory with `npm install --no-save --ignore-scripts ws@8.23.4`. Then run the normal deployment from the Mac.

Reel Cleared defaults to fully promoted torrents that have seeded for 14 days or reached ratio 1.0. Use `REEL_CLEAR_SEED_DAYS` and `REEL_CLEAR_RATIO` in `config/reel.env` to override the thresholds. Existing `config/reel-clear-seed-days` and `config/reel-clear-ratio` files remain effective for thresholds that are unset.

### Radar poster artwork

Copy the **API Read Access Token** from [TMDB account API settings](https://www.themoviedb.org/settings/api). Save the token on its own line in `config/tmdb-read-token` on the Mac for local testing or `/storage/apps/reel-universe/config/tmdb-read-token` on the Pi for production. Set the file mode to `600`. `TMDB_TOKEN_FILE` can point to a different private token file.

Radar loads posters as search cards scroll into view. Titles need an identifiable release year, or first-air year for series. Missing or ambiguous matches show a placeholder. The TV receives artwork from Reel Universe, and the TMDB request carries only the cleaned title and year.

### Enable Play in Plex on the LG TV

Install the native Plex app on each TV, sign in, and open it so it connects to your Plex server. The following command lists the Plex client names and IDs using your saved token. Run it from the Reel Universe directory on the Pi.

```bash
node --input-type=module <<'JS'
import { plexRequest } from './server/plex-playback.js'

const { MediaContainer } = await plexRequest('/clients')
for (const client of [MediaContainer?.Server ?? []].flat()) {
  console.log(client.name || client.host, client.machineIdentifier)
}
JS
```

Add each TV to `config/playback-tvs.json` on the Pi. Use a unique ID, the MAC address of the TV's active network interface, and the native Plex client's `machineIdentifier` from the command above.

```json
[
  { "id": "living-room", "mac": "00:11:22:33:44:55", "plexClientId": "living-room-plex-id" }
]
```

The Pi and TVs must be on the same IPv4 LAN so the Pi can look up the requesting TV by MAC address. DHCP can assign a new IP without changing playback configuration. Update the MAC address if a TV switches between Wi-Fi and Ethernet.

After installing the Reel Universe launcher, test **Play in Plex** from Reel Library with a promoted movie that Plex has indexed and Transmission is still seeding. Accept LG's connection prompt on the first launch. Reel Universe stores the playback pairing as `config/playback-<id>.key` on the Pi.

## webOS launcher

The Pi builds the installer and serves it for download. The Mac needs the `.ipk`, Node.js, and LG's webOS CLI.

After running setup on the Pi, install the LG CLI there once to get `ares-package`. [LG CLI installation guide](https://webostv.developer.lge.com/develop/tools/cli-installation)

```bash
npm install -g @webos-tools/cli
npm run package:webos
```

The command packages the launcher with `REEL_PUBLIC_HOST` and `PORT`, or with `REEL_PUBLIC_URL` if set. It prints the download URL, which ends in `/downloads/reel-universe.ipk`. Open that URL on the Mac while Reel Universe is running on the Pi.

### Register an LG TV on the Mac

Install LG's webOS CLI on the Mac with the same `npm install -g @webos-tools/cli` command. Install the Developer Mode app on the TV, sign in with an LG Developer account, and enable Developer Mode. In Mac Terminal, add the TV to the CLI, replacing `192.168.0.100` with the TV's IP address and `my-lg` with the name you want to use.

```bash
ares-setup-device -a my-lg -i 'host=192.168.0.100' -i 'port=9922' -i 'username=prisoner'
```

Turn on **Key Server** in the TV's Developer Mode app. Run the command below on the Mac and enter the passphrase shown on the TV when Terminal prompts you. [LG Developer Mode guide](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app#connecting-tv-and-pc)

```bash
ares-novacom -d my-lg --getkey
```

Check the connection. When the CLI returns the TV's system information, the device is ready for `ares-install`.

```bash
ares-device --system-info -d my-lg
```

### Install the downloaded launcher

Use the device name you registered. The same package works on both TVs.

```bash
ares-install -d my-lg ~/Downloads/reel-universe.ipk

# Optionally launch it from the Mac
ares-launch -d my-lg com.shadey216.reelradar
```

If the Pi's app address changes, run `npm run package:webos` again and install the newly downloaded package.

Extend the TV's Developer Mode session before it expires. LG removes sideloaded apps when Developer Mode is disabled. [LG Developer Mode guide](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app#extending-developer-mode-time)
