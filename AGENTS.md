# Repository Guidelines

## Project Structure

- `src/views/` contains Radar, Relay, and Library. Put shared Vue components in `src/components/` and view styles in `src/styles/`.
- `server/` contains the Node HTTP API and integrations with Transmission, Plex, ffprobe, and TMDB. `scripts/` handles setup, service management, and deployment.
- Keep Zod schemas in `server/schemas/` by integration or input. Callers handle I/O, defaults, and error messages.
- `test/` contains Vitest suites. `assets/` holds shared artwork, `docs/screenshots/` holds README screenshots, and `webos/` contains the optional LG launcher and its icons.

## Development Commands

Use Node.js 24 or later and run commands from the repository root.

- `npm ci` installs the locked dependencies.
- `npm start` runs the API and serves the built frontend. For hot reload, also run `npm run dev` and open the Vite URL. Vite proxies `/api` to the backend.
- `npm run build` writes the production frontend to `dist/`.
- `npm run typecheck` checks TypeScript in Node and Vue. `npm run check` also runs server syntax checks, Vitest, and the Vite build. GitHub Actions runs the full check on pull requests and pushes to `main`.

## Coding Style

Match nearby code. Use two-space indentation, single quotes, and omit trailing semicolons in JavaScript. Use ES modules with explicit extensions for relative imports, `camelCase` for functions and variables, and `PascalCase.vue` for Vue components. Preserve Vite's `chrome68` target and remote-control navigation. Check edited shell scripts with `shellcheck -x`.

## Testing

Name suites `test/<feature>.test.js` or `test/<feature>.test.ts`. Run all suites with `npm test` or a focused suite with `npm test -- test/relay-remove.test.js`. Cover changed behavior and relevant failure paths using temporary files and mocked service responses. For UI changes, verify keyboard or TV remote focus as applicable.

## Commits and Pull Requests

Use short imperative subjects such as “Retry timed-out ffprobe runs on the next Relay scan.” Describe the change and how you verified it, link relevant issues, and include screenshots for visible changes. Run `npm run check` before submitting.

## Configuration and Safety

Use `config/reel.env.example` as the template. Keep local settings, credentials, and pairing keys out of Git. Use test fixtures for torrent removal and promotion. Keep work local unless a push or deployment is explicitly requested. See the [README](README.md) for Linux setup and the [webOS guide](docs/webos.md) for TV setup.
