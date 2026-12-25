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

The Pi keeps serving the current release while the new build transfers into `run/deploy.*`. After validation, it stops Reel Universe, saves the previous release in that directory, and starts the new one. The Pi restores the previous release if activation or its local health check fails. Check `activation.log` in the deployment directory if the Mac disconnects during activation.

The deployment preserves the Pi's `config/`, `run/`, `node_modules/`, and packaged webOS apps. Install any changed runtime dependencies on the Pi before deploying. Override the defaults with `REEL_DEPLOY_HOST`, `REEL_DEPLOY_DIR`, or `REEL_HEALTH_URL` when needed.

Before the first Reel Library deploy on an existing Pi, install its server dependency from the deployed project directory with `npm install --no-save --ignore-scripts ws@8.23.4`. Then run the normal deployment from the Mac.

Reel Cleared defaults to fully promoted torrents that have seeded for 14 days or reached ratio 1.0. Optional persistent overrides can be placed on the Pi in `config/reel-clear-seed-days` and `config/reel-clear-ratio`; deployment preserves both files. The equivalent runtime variables are `REEL_CLEAR_SEED_DAYS` and `REEL_CLEAR_RATIO`.

### Radar poster artwork

Copy the **API Read Access Token** from [TMDB account API settings](https://www.themoviedb.org/settings/api). Save the token on its own line in `config/tmdb-read-token` on the Mac for local testing or `/storage/apps/reel-universe/config/tmdb-read-token` on the Pi for production. Set the file mode to `600`. `TMDB_TOKEN_FILE` can point to a different private token file.

Radar loads posters as search cards scroll into view. Titles need an identifiable release year, or first-air year for series. Missing or ambiguous matches show a placeholder. The TV receives artwork from Reel Universe, and the TMDB request carries only the cleaned title and year.

### Play in Plex on multiple TVs

Put the enrolled TVs in `config/playback-tvs.json` on the Pi. Each TV needs a unique ID, the hardware address of its LAN interface, and the native Plex client's `machineIdentifier` from the Plex server's `/clients` response while Plex is open on that TV.

```json
[
  { "id": "living-room", "mac": "00:11:22:33:44:55", "plexClientId": "living-room-plex-id" }
]
```

The Pi and TVs must be on the same IPv4 LAN so the Pi can look up each TV's hardware address from the address that made the playback request. DHCP can assign a new IP without changing the configuration. Update the hardware address if a TV switches between Wi-Fi and Ethernet. Confirm LG's connection prompt on the first launch. SSAP keys are stored separately as `config/playback-<id>.key` on the Pi and are preserved across deploys.

## webOS launcher

The `webos/` directory is a hosted web app that redirects to the Pi. Package and install it with LG's current webOS CLI:

```bash
ares-package ./webos -o ./packages
ares-install -d <TV_DEVICE_NAME> ./packages/com.shadey216.reelradar_3.0.2_all.ipk
ares-launch -d <TV_DEVICE_NAME> com.shadey216.reelradar
```

The launcher targets the fixed Pi address `192.168.0.25:8788`.
