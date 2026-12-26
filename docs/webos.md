# LG webOS setup

Complete [server setup](../README.md#server-setup) and open Reel Universe in a browser before installing the TV launcher. The server builds and serves the installer. To install it on the TV, use a computer on the same network with Node.js and LG's webOS CLI.

## Build the launcher on the server

Install the LG CLI on the server once to get `ares-package`. Run the build command from the Reel Universe directory. [LG CLI installation guide](https://webostv.developer.lge.com/develop/tools/cli-installation)

```bash
npm install -g @webos-tools/cli
npm run package:webos
```

The command packages the launcher with `REEL_PUBLIC_HOST` and `PORT`, or with `REEL_PUBLIC_URL` if set. It prints a download URL ending in `/downloads/reel-universe.ipk`. Open that URL in a browser while Reel Universe is running on the server.

## Register an LG TV with the webOS CLI

Install LG's webOS CLI on your computer with `npm install -g @webos-tools/cli`. Install the Developer Mode app on the TV, sign in with an LG Developer account, and enable Developer Mode. In a terminal on your computer, add the TV to the CLI, replacing `192.168.0.100` with the TV's IP address and `my-lg` with the name you want to use.

```bash
ares-config --profile tv
ares-setup-device -a my-lg -i "host=192.168.0.100" -i "port=9922" -i "username=prisoner"
```

Turn on **Key Server** in the TV's Developer Mode app. Run the command below in the same terminal and enter the passphrase shown on the TV when prompted. [LG Developer Mode guide](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app#connecting-tv-and-pc)

```bash
ares-novacom -d my-lg --getkey
```

Check the connection. When the CLI returns the TV's system information, the device is ready for `ares-install`.

```bash
ares-device --system-info -d my-lg
```

## Install the downloaded launcher

Open a terminal in the folder containing `reel-universe.ipk`. Use the device name you registered. Install the same package on each registered TV.

```bash
ares-install -d my-lg reel-universe.ipk
```

To open the app immediately after installation, run the launch command.

```bash
ares-launch -d my-lg com.shadey216.reelradar
```

Use the remote to switch between Radar, Relay, and Library. Back closes an active modal first, returns from Relay or Library to Radar, and exits from Radar's root view.

Extend the TV's Developer Mode session before it expires. LG removes sideloaded apps when Developer Mode is disabled. [LG Developer Mode guide](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app#extending-developer-mode-time)

## Enable Play in Plex on the LG TV

The server needs `ip` from `iproute2` for TV playback discovery. Keep the server and TVs on the same IPv4 LAN so the server can look up the requesting TV by MAC address. DHCP can assign a new IP without changing playback configuration. Update the MAC address if a TV switches between Wi-Fi and Ethernet.

Install the native Plex app on the TV, sign in, and leave Plex open. Run this from the Reel Universe directory in a terminal on the server.

```bash
npm run setup:tv
```

Setup shows each TV's Plex-reported name and LAN address, then suggests a unique ID from that name. For example, `Living Room TV` becomes `living-room-tv`. Press Enter to accept the suggestion, type your own ID, or enter `-` to skip the TV. The ID appears in the playback picker. Setup saves the MAC address and the Plex client's `machineIdentifier` in `config/playback-tvs.json`.

If a TV is missing, open Plex on that TV and run setup again. Existing registrations and pairing keys are preserved.

<details>
<summary>Enroll a TV manually</summary>

Run this command from the Reel Universe directory on the server while the native Plex app is open on the TV.

```bash
node --input-type=module <<'JS'
import { plexRequest } from './server/plex-playback.js'

const { MediaContainer } = await plexRequest('/clients')
for (const client of [MediaContainer?.Server ?? []].flat()) {
  console.log(client.name || client.host, client.machineIdentifier)
}
JS
```

Add the TV to `config/playback-tvs.json` on the server. Use a unique ID, the MAC address of the TV's active network interface, and the native Plex client's `machineIdentifier` from the command above.

```json
[
  { "id": "living-room", "mac": "00:11:22:33:44:55", "plexClientId": "living-room-plex-id" }
]
```

</details>

Test **Play in Plex** from Reel Library with a promoted movie that Plex has indexed and Transmission is still seeding. Accept LG's connection prompt on the first launch. Reel Universe stores the playback pairing as `config/playback-<id>.key` on the server.

The server checks the certificate presented by the TV when it opens LG's webOS control connection. The bundled certificate is at `certs/lg-tv-ssap.pem`. To use a different verified certificate, store it at `config/lg-tv-ssap.pem` and set `LG_SSAP_CERT_FILE=config/lg-tv-ssap.pem` in `config/reel.env`. If your configuration explicitly points to the previous bundled location, update it to `certs/lg-tv-ssap.pem` or remove the override to use the new default.

## After a server restore or address change

Follow [Back up and restore](../README.md#back-up-and-restore) to restore `config/`, including `playback-tvs.json` and each `playback-<id>.key`. For example, the `living-room` entry uses `playback-living-room.key`. The webOS CLI stores its device registrations on the computer used to install the launcher. Test **Play in Plex** on each TV after the restore.

If the server's app URL changed, run `npm run package:webos` again and install the newly downloaded `.ipk` on the TVs.
