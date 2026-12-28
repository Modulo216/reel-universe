# TypeScript and Zod migration

Temporary tracker for `feature/typescript-migration`, based on `v4.1.0` (`774a19a`). Develop and review the migration on this branch, then merge through a pull request to `main`. Delete this tracker from the branch before merging.

## Baseline

- [x] Confirm the JavaScript baseline. On Node.js 24.23.0, `npm run check` passed all 94 tests across 15 files and built the frontend with Vite.
- [x] Rechecked the baseline at `80ed693` before Batch 1. Node.js 24.23.0 passed the same 94 tests across 15 files and the Vite build.

## Approach

- Start with Node.js 24's native TypeScript support for server and CLI files. Prove it with the first batch. Use explicit relative file extensions, `import type`, and a strict Node configuration with `NodeNext`, `noEmit`, `allowImportingTsExtensions`, `verbatimModuleSyntax`, and `erasableSyntaxOnly`. [Node.js TypeScript support](https://nodejs.org/download/release/v24.14.0/docs/api/typescript.html)
- Add a separate browser configuration and use `vue-tsc` to check Vue components. Vite still builds the frontend for `chrome68`. Keep the Node and browser environments separate so server dependencies and credentials stay on the server. [Vue TypeScript guide](https://vuejs.org/guide/typescript/overview)
- Keep JavaScript imports working during the transition. Use TypeScript for internal contracts and Zod at boundaries that receive untrusted data. Infer types from schemas where they describe the same data. Allow extra fields and model legitimate omissions in upstream responses. Preserve the existing error messages, fallbacks, and HTTP statuses where possible. [Zod](https://zod.dev/)
- Organize server-side Zod definitions by integration or input in `server/schemas/`. Keep I/O, fallback decisions, and error handling in the modules that use the schemas.
- Run the affected Vitest files and `npm run check` after each batch. When a box is complete, add the commit or check-run link and a short verification note below it. Record any behavior change separately so reviewers can distinguish it from the migration.

## 1. Toolchain and pilot

- [x] Added TypeScript 6.0.3, Node 24 type definitions, and `vue-tsc` 3.4.5 as development dependencies. `npm run typecheck` checks the strict Node and Vue projects and runs as part of `npm run check`.
- [x] Converted `server/transmission-diagnostics.ts` and `src/relay-downloads.ts`. Moved the two existing progress-helper tests into a `.test.ts` suite and verified mixed Vitest discovery. The staged release preflight checks both server extensions.

Verification on Node.js 24.23.0. A clean `npm ci` and `npm run check` passed both type checks, all 94 tests across 16 files, and the Vite build targeting `chrome68`. Native Node ran the diagnostics against fixtures and started Reel Universe from the JavaScript entrypoint. The built page and Relay progress endpoint returned HTTP 200 with a local Transmission fixture. ShellCheck and Bash syntax validation passed for the staged release script.

## 2. Configuration and storage

- [x] Converted `server/config.ts` and `server/storage.ts` and added Zod 4.6.7 as a runtime dependency. The definitions in `server/schemas/` validate known settings and the first `findmnt` result. Shell overrides, legacy paths, clearance defaults, and storage safety checks retain their behavior.
- [x] Verified fresh and existing setup against fixtures. Setup used `config/reel.env.example`, preserved existing config and private files, and identified invalid settings without echoing their values. The storage tests cover valid mounts, nullable fields, malformed output, and an unavailable `findmnt`.

Verification on Node.js 24.23.0. `npm run check` passed both type checks, all 97 tests across 17 files, and the Vite build. After a runtime-only `npm ci --omit=dev`, native setup and `setup -- --check` passed against local Transmission, Plex, and mount fixtures. The staged preflight reports a missing Zod installation before loading configuration or stopping the service. ShellCheck passed for the activation script. Install Zod from the lockfile on the server before deploying this batch.

## 3. Radar discovery

- [x] Converted `server/feed.ts`, `server/search-relevance.ts`, `server/av-fit.ts`, and `server/movie-library.ts`. The RSS schema in `server/schemas/feed.ts` validates the feed structure and handles sparse items. Verified Recommended feed order, title and year ranking, Reel Certified picks, and duplicate matching.
- [x] Converted `server/radar-posters.ts`. The TMDB schema in `server/schemas/tmdb.ts` validates the response fields used for title, year, and artwork selection. Malformed rows are skipped, and a malformed response envelope can be retried on the next request. Tests cover missing artwork, shared poster requests, and rate-limit backoff. [TMDB movie search](https://developer.themoviedb.org/reference/search-movie), [TMDB TV search](https://developer.themoviedb.org/reference/search-tv).

Verification on Node.js 24.23.0. `npm run check` passed both type checks, all 99 tests across 17 files, and the Vite build. A native server smoke test used local upstream fixtures to verify Recommended ordering, search ranking, duplicate matching, and poster delivery through the normal HTTP endpoints.

## 4. Transmission and Relay reads

- [x] Added a shared TypeScript client for session status, torrent reads, Radar handoff, and removal. The Zod definitions in `server/schemas/transmission.ts` validate the response envelope and consumed fields. A missing or malformed torrent list surfaces an RPC error. The client retains the Transmission 4 request format, session-ID handshake, and timeout diagnostics. [Transmission 4.1 RPC specification](https://github.com/transmission/transmission/blob/4.1.5/docs/rpc-spec.md).
- [x] Moved Relay's typed status projection, completed summaries, active downloads, and clearance checks into `server/relay-torrents.ts`. The progress endpoint reads Transmission independently of completed-file inspection and Plex indexing.

Verification on Node.js 24.23.0. `npm run check` passed both type checks, all 101 tests across 18 files, and the Vite build. A native server smoke test used local Transmission and Plex fixtures to verify session negotiation, live progress during a held Plex check, indexed and pending promotion states, clearance, and status. Existing tests also passed for timeout diagnostics, Radar handoff, setup, and manual removal.

## 5. Media verification and promotion

- [x] Converted `server/media-verification.ts` and added the ffprobe schema in `server/schemas/ffprobe.ts`. Optional metadata and extra fields are supported. Malformed metadata makes verification unavailable and leaves promotion manual. Verified default-track selection, timeout retry, and probe-cache reuse. [ffprobe documentation](https://ffmpeg.org/ffprobe.html).
- [x] Moved inspection and hard-link promotion into `server/relay-promotion.ts`. Inspected files carry link paths only in states where inspection found a source. Concurrent scans share promotion work, and promotion invalidates the Plex index cache.

Verification on Node.js 24.23.0. `npm run check` passed both type checks, all 103 tests across 18 files, and the Vite build. A native smoke test with ffprobe 9.0.2 verified default E-AC-3 selection on a silent fixture, shared auto-promotion, and a real hard link while Plex sync was pending. It also checked manual promotion, preservation of an existing destination, and rejection of a source outside the download directory.

## 6. Plex playback and TV discovery

- [x] Converted Plex playback and library indexing to TypeScript. The schemas in `server/schemas/plex.ts` and `server/schemas/ssap.ts` validate clients, media, queues, poster paths, and LG messages. Invalid media rows keep their original positions so Plex version indexes and multipart offsets stay accurate. Verified browser links, poster proxy behavior, warm and cold startup, and bounded client lookup retries. [Plex Media Server API](https://developer.plex.tv/pms/), [LG webOS reference client](https://github.com/ConnectSDK/Connect-SDK-Android-Core/blob/master/src/com/connectsdk/service/webos/WebOSTVServiceSocketClient.java).
- [x] Converted TV discovery and moved saved device and neighbor record validation into `server/schemas/playback-devices.ts`. Setup preserves legacy fields when saving registrations. Playback resolves the destination using the configured MAC and Plex client ID after an IP change. Both setup commands still use their existing JavaScript entrypoints. [Linux neighbor table documentation](https://man7.org/linux/man-pages/man8/ip-neighbour.8.html).

Verification on Node.js 24.23.0. `npm run check` passed both type checks, all 105 tests across 18 files, and the Vite build. A native Node smoke test used loopback Plex and certificate-verified WSS fixtures. It confirmed separate playback targets, reuse of a saved pairing key, write permissions for a new key, warm and cold launch timing, browser links, and poster delivery.

## 7. HTTP requests and public API types

- [x] Added Zod schemas in `server/schemas/http.ts` for Relay removal and promotion, Library playback, and Radar handoff. Requests with malformed bodies or invalid selections return 400 before downstream work. The handlers retain LAN, origin, CSRF, mount, and path checks. The shared body reader returns 413 for requests over the existing size limits.
- [x] Added public response contracts in `shared/api.ts` and type-only imports in the server and browser playback helper. Relay's public torrent and file responses omit absolute download and link paths. Radar and Library keep source URLs, provider credentials, and internal playback data on the server. The TypeScript handlers run through the existing JavaScript entrypoint.

Verification on Node.js 24.23.0. `npm run check` passed both type checks, all 106 tests across 19 files, and the Vite build. Loopback HTTP tests verified early rejection for all four mutations, response payloads for valid requests, and absence of private fields. Native Node served the built app and health endpoints through `server/index.js` and returned HTTP 413 without calling Transmission.

## 8. Vue frontend

- [x] Converted the Vue entrypoint, shared components, and navigation helper to TypeScript. Typed props, emits, and DOM refs, and kept Plex playback on the shared API contract. `index.html` now loads `src/main.ts`.
- [x] Converted Radar, Relay, and Library to `<script setup lang="ts">` using the response types in `shared/api.ts`. The Vue type check now covers the entire frontend without `allowJs`. Vite still targets `chrome68`.

Verification on Node.js 24.23.0. `npm run check` passed both type checks, all 106 tests across 19 files, and the Vite build. Local Chrome smoke tests against mocked APIs covered Radar search and posters, duplicate warnings and handoff, Relay download progress during an in-flight completed scan, promotion and removal-dialog focus, and Library refresh and playback. The smoke test simulated webOS user-agent detection and the remote Back key. Testing on physical TVs remains in Batch 10.

## 9. Server and CLI cutover

- [x] Converted the server entrypoint, setup, TV enrollment, runtime configuration CLI, and Vite and Vitest configs to TypeScript. Updated the npm commands, syntax checks, and shell callers. Bash and the webOS launcher template retain their native formats.
- [x] The service PID check recognizes both exact entrypoint paths. A Linux test covers both paths, a similarly named script, and a different checkout. In an ARM64 Linux container, a staged TypeScript release failed its final health check and rolled back to the actual v4.1.0 server and start script. A healthy staged release then started and served the build.
- [x] Converted 12 existing suites to TypeScript. Vitest still discovers the six JavaScript integration suites with partial service mocks. Verified the staged preflight rejects missing Zod before stopping the legacy server. After installing Zod from the new lockfile, the original runtime dependencies remained available for rollback.

Verification used Node.js 24.23.0 on macOS and 24.24.0 on ARM64 Linux. `npm run check` passed both type checks and the Chrome 68 build on both platforms. Linux passed all 107 tests across 20 files. macOS passed 106 tests and skipped the Linux PID test. ShellCheck and Bash syntax checks passed for the edited scripts. The Linux rehearsal also exercised `npm start`, setup checks against local service fixtures, the TV CLI’s interactive-terminal guard, and package build and download with a stub LG packager. Production and physical TVs remain for Batch 10.

## 10. Review and merge

- [ ] Run `npm ci` and `npm run check` in a clean Node 24 checkout with no private config. Rehearse setup and restore with fixtures, then verify the Linux/Pi startup path and webOS package build and download.
- [ ] Smoke-test Radar search, Relay progress and promotion, and Library playback in a browser and on both the current and older LG webOS engines. Use a disposable torrent fixture for removal checks and confirm its promoted hard link survives.
- [ ] Review GitHub Checks and the CodeQL results for the pull request. Capture the final verification and any migration notes in the PR description. Delete this tracker in the final branch commit, verify Checks again, and merge through the pull request.
