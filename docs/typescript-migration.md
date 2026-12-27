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

- [ ] Convert `server/plex-playback.js` and type the Plex client, library, queue, and poster data actually used, along with the LG launch and pairing messages. Verify browser links, poster proxy behavior, warm and cold startup, and the client lookup retry window.
- [ ] Convert `server/playback-devices.js` and validate saved TV entries and the input used for discovery. Confirm that an existing `playback-tvs.json` and pairing keys still work, and that a DHCP address change keeps playback on the right TV. Scope setup CLI entrypoint changes to Batch 9.

## 7. HTTP requests and public API types

- [ ] Validate mutation bodies at the server boundary one route at a time. Start with Relay removal and promotion, then cover Library playback and Radar handoff. Keep the LAN, origin, CSRF, mount, and path checks in place. Verify that a malformed request reaches neither Transmission nor a file mutation.
- [ ] Define the public response types Radar, Relay, and Library consume. Keep secret-bearing server fields out of the public types and responses. Use type-only imports for shared contracts and finish typing the HTTP handlers before the entrypoint cutover.

## 8. Vue frontend

- [ ] Convert the shared components, `src/main.js`, and navigation and playback helpers. Type component props and events and update the `index.html` entrypoint when `src/main.ts` is ready.
- [ ] Convert Radar, Relay, and Library in separate commits using `<script setup lang="ts">` and the public API types. Check the browser interactions for each view and preserve focus movement, refresh behavior, and playback destination selection on webOS.

## 9. Server and CLI cutover

- [ ] Rename the server and CLI entrypoints when their imports are ready. Update `package.json`, `vite.config.js` or its replacement, and the shell references in `start.sh`, `service-pid.sh`, `deploy.sh`, and `activate-release.sh` in the same batch as the corresponding rename. Keep Bash and the webOS launcher template in their native formats.
- [ ] During the cutover, recognize both exact `server/index.js` and `server/index.ts` process paths so activation can stop the current JavaScript release and recover from a failed TypeScript release. Test PID matching, stop/start, health checks, and rollback from the staged TypeScript release to `v4.1.0` on Linux.
- [ ] Move the remaining JavaScript tests and tooling configs as appropriate. Update startup syntax checks, test discovery, and any permanent docs that name old entrypoints. Confirm that Zod is installed from the updated lockfile on the server before activation and that the rollback dependencies remain available.

## 10. Review and merge

- [ ] Run `npm ci` and `npm run check` in a clean Node 24 checkout with no private config. Rehearse setup and restore with fixtures, then verify the Linux/Pi startup path and webOS package build and download.
- [ ] Smoke-test Radar search, Relay progress and promotion, and Library playback in a browser and on both the current and older LG webOS engines. Use a disposable torrent fixture for removal checks and confirm its promoted hard link survives.
- [ ] Review GitHub Checks and the CodeQL results for the pull request. Capture the final verification and any migration notes in the PR description. Delete this tracker in the final branch commit, verify Checks again, and merge through the pull request.
