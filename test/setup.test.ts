import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'vitest'
import type { TestContext } from 'vitest'
import { CONFIG_FILE, readConfig } from '../server/config.ts'
import { checkHardLinks, checkPlexLibrary, createSetupConfig } from '../scripts/setup.ts'
import { registerPlaybackTvs } from '../scripts/setup-tv.ts'

async function workspace({ onTestFinished }: TestContext) {
  const directory = await mkdtemp(path.join(await realpath(tmpdir()), 'reel-setup-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  return directory
}

test('TV setup asks only for a unique ID and preserves existing settings and pairing keys', async (t) => {
  const directory = await workspace(t)
  const file = path.join(directory, 'playback-tvs.json')
  const key = path.join(directory, 'playback-living-room.key')
  const existing = { id: 'living-room', label: 'Legacy label', mac: '02:00:00:00:00:01', plexClientId: 'plex-living-room' }
  const concurrent = { id: 'office', mac: '02:00:00:00:00:03', plexClientId: 'plex-office' }
  await writeFile(file, JSON.stringify([existing]), { mode: 0o600 })
  await writeFile(key, 'fixture-pairing', { mode: 0o600 })
  const answers = ['../invalid', 'living-room', 'Guest-Room']
  const tvs = [
    { ...existing, address: '192.0.2.1' },
    { address: '192.0.2.2', mac: '02:00:00:00:00:02', plexClientId: 'plex-guest-room' },
  ]
  assert.equal(await registerPlaybackTvs(tvs, {
    file,
    log: () => {},
    ask: async (prompt) => {
      assert.match(prompt, /^TV ID/)
      if (answers.length === 1) await writeFile(file, JSON.stringify([existing, concurrent]))
      const answer = answers.shift()
      assert.ok(typeof answer === 'string')
      return answer
    },
  }), 1)
  const added = { id: 'guest-room', mac: '02:00:00:00:00:02', plexClientId: 'plex-guest-room' }
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), [existing, concurrent, added])
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.equal(await readFile(key, 'utf8'), 'fixture-pairing')
  assert.equal(await registerPlaybackTvs(tvs, {
    file, log: () => {}, ask: () => assert.fail('Rerunning setup must skip registered TVs.'),
  }), 0)
})

test('TV setup suggests available IDs and lets Enter accept or a dash skip', async (t) => {
  const directory = await workspace(t)
  const file = path.join(directory, 'playback-tvs.json')
  const existing = { id: 'living-room-tv', mac: '02:00:00:00:00:01', plexClientId: 'plex-1' }
  await writeFile(file, JSON.stringify([existing]), { mode: 0o600 })
  const tvs = [
    { name: 'Líving Room TV', address: '192.0.2.2', mac: '02:00:00:00:00:02', plexClientId: 'plex-2' },
    { name: 'Living Room TV', address: '192.0.2.3', mac: '02:00:00:00:00:03', plexClientId: 'plex-3' },
    { name: '!!!', address: '192.0.2.4', mac: '02:00:00:00:00:04', plexClientId: 'plex-4' },
  ]
  const answers = [['living-room-tv-2', ''], ['living-room-tv-3', ''], ['lg-tv', '-']]
  assert.equal(await registerPlaybackTvs(tvs, {
    file, log: () => {}, ask: async (prompt) => {
      const next = answers.shift()
      assert.ok(next)
      const [expected, answer] = next
      assert.ok(prompt.includes(`[${expected}]`), prompt)
      return answer
    },
  }), 2)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), [
    existing,
    { id: 'living-room-tv-2', mac: tvs[0].mac, plexClientId: tvs[0].plexClientId },
    { id: 'living-room-tv-3', mac: tvs[1].mac, plexClientId: tvs[1].plexClientId },
  ])
})

test('fresh setup records the mounted drive and honors one port for local health and the launcher', async (t) => {
  const projectDir = await workspace(t)
  const storage = path.join(projectDir, 'external drive')
  const env = {
    PORT: '8881', REEL_STORAGE_ROOT: storage, TRANSMISSION_RPC_URL: 'http://127.0.0.1:9092/transmission/rpc',
    REEL_DEPLOY_HOST: 'deployer@media-pi.local',
  }
  const created = await createSetupConfig({
    projectDir, env, lanAddress: () => '192.168.1.70',
    findMount: async (root) => {
      assert.equal(root, storage)
      return { uuid: 'fixture-drive' }
    },
  })
  assert.equal(created, true)
  const settings = readConfig({ projectDir, env: {} })
  assert.equal((await stat(path.join(projectDir, CONFIG_FILE))).mode & 0o777, 0o600)
  assert.equal(settings.storageUuid, 'fixture-drive')
  assert.equal(settings.movieDir, path.join(storage, 'movies'))
  assert.equal(settings.downloadDir, path.join(storage, 'torrents/complete'))
  assert.equal(settings.publicUrl?.origin, 'http://192.168.1.70:8881')
  assert.equal(settings.healthUrl.href, 'http://127.0.0.1:8881/api/status')
  assert.equal(settings.plexPlaybackUrl.origin, 'http://192.168.1.70:32400')
  assert.equal(settings.transmissionRpcUrl.port, '9092')
  assert.equal(settings.deployHost, 'deployer@media-pi.local')
  assert.equal(settings.plexTokenFile, path.join(projectDir, 'config/plex-token'))
  assert.equal(settings.clearSeedDays, 14)
  assert.equal(settings.clearRatio, 1)
  assert.equal(readConfig({ projectDir, env: { PORT: '9999' } }).publicUrl?.port, '9999')
})

test('setup preserves an existing installation’s credentials, thresholds and edited settings', async (t) => {
  const projectDir = await workspace(t)
  const env = { REEL_STORAGE_UUID: 'existing-drive', REEL_PUBLIC_HOST: 'media-host.local' }
  const legacy = new Map([
    ['config/iptorrents-feed-url', 'fixture-private-feed'],
    ['config/tmdb-read-token', 'fixture-private-token'],
    ['config/plex-token', 'fixture-plex-token'],
    ['config/playback-tvs.json', '[{"id":"living-room"}]'],
    ['config/playback-living-room.key', 'fixture-private-key'],
    ['config/reel-clear-seed-days', '21'],
    ['config/reel-clear-ratio', '1.5'],
  ])
  await mkdir(path.join(projectDir, 'config'))
  for (const [file, content] of legacy) await writeFile(path.join(projectDir, file), content, { mode: 0o600 })
  const original = readConfig({ projectDir, env })
  const noMountProbe = () => assert.fail('An existing installation must preserve its configured drive')
  assert.equal(await createSetupConfig({ projectDir, env, findMount: noMountProbe }), true)
  const upgraded = readConfig({ projectDir, env: {} })
  assert.equal(upgraded.storageUuid, original.storageUuid)
  assert.ok(original.publicUrl)
  assert.equal(upgraded.publicUrl?.origin, original.publicUrl.origin)
  assert.equal(upgraded.plexTokenFile, original.plexTokenFile)
  assert.equal(upgraded.clearSeedDays, 21)
  assert.equal(upgraded.clearRatio, 1.5)

  const localConfig = path.join(projectDir, CONFIG_FILE)
  const editedConfig = '# Local preferences\nPORT=8888\nREEL_CLEAR_RATIO=2\n'
  await writeFile(localConfig, editedConfig)
  assert.equal(await createSetupConfig({ projectDir, env: { PORT: '9999' }, findMount: noMountProbe }), false)
  assert.equal(await readFile(localConfig, 'utf8'), editedConfig)
  assert.equal(readConfig({ projectDir, env: {} }).clearRatio, 2)
  const overrides = readConfig({ projectDir, env: {
    PORT: '', REEL_CLEAR_RATIO: '-1', REEL_CLEAR_SEED_DAYS: '', UNRELATED_SETTING: 'ignored',
  } })
  assert.equal(overrides.port, 8788)
  assert.equal(overrides.clearRatio, 1)
  assert.equal(overrides.clearSeedDays, 14)
  for (const [file, content] of legacy) {
    const filename = path.join(projectDir, file)
    assert.equal(await readFile(filename, 'utf8'), content)
    assert.equal((await stat(filename)).mode & 0o777, 0o600)
  }
})

test('setup leaves unmounted fresh storage untrusted, even when the feed is already present', async (t) => {
  const projectDir = await workspace(t)
  await mkdir(path.join(projectDir, 'config'))
  await writeFile(path.join(projectDir, 'config/iptorrents-feed-url'), 'fixture-private-feed', { mode: 0o600 })
  await createSetupConfig({ projectDir, env: {}, lanAddress: () => '', findMount: async () => ({ uuid: null }) })
  const settings = readConfig({ projectDir, env: {} })
  assert.equal(settings.storageUuid, '')
  assert.equal(settings.publicUrl, null)
})

test('configuration errors identify the setting without echoing private values', async (t) => {
  const projectDir = await workspace(t)
  for (const port of ['invalid-fixture-value', '0', '65536', '8788.5']) {
    assert.throws(() => readConfig({ projectDir, env: { PORT: port } }), {
      message: 'PORT must be a number from 1 to 65535.',
    })
  }
  assert.throws(() => readConfig({ projectDir, env: {
    TRANSMISSION_RPC_URL: 'http://fixture-user:fixture-password@127.0.0.1:9091/transmission/rpc',
  } }), { message: 'TRANSMISSION_RPC_URL must be an HTTP or HTTPS URL without credentials.' })
  assert.throws(() => readConfig({ projectDir, env: {
    PLEX_BASE_URL: 'https://plex.example.invalid/library?token=fixture-private-token',
  } }), { message: 'PLEX_BASE_URL must be an HTTP or HTTPS URL without credentials or a path.' })
})

test('the setup hard-link probe removes its temporary files', async (t) => {
  const directory = await workspace(t)
  const downloads = path.join(directory, 'downloads')
  const movies = path.join(directory, 'movies')
  await Promise.all([mkdir(downloads), mkdir(movies)])
  await checkHardLinks(downloads, movies)
  assert.deepEqual(await readdir(downloads), [])
  assert.deepEqual(await readdir(movies), [])
  assert.throws(() => readConfig({ projectDir: directory, env: {
    REEL_STORAGE_ROOT: directory, REEL_MOVIE_DIR: movies, REEL_DOWNLOAD_DIR: path.join(movies, 'nested'),
  } }), /separate directories/)
})

test('setup requires a valid Plex token and a library for the movie directory', async (t) => {
  const projectDir = await workspace(t)
  const plexTokenFile = path.join(projectDir, 'plex-token')
  const movieDir = path.join(projectDir, 'movies')
  const server = createServer((request, response) => {
    if (request.url === '/identity') return response.writeHead(200).end()
    if (request.url !== '/library/sections' || request.headers['x-plex-token'] !== 'valid-fixture-token') {
      return response.writeHead(401).end()
    }
    response.end(JSON.stringify({ MediaContainer: { Directory: [{ Location: [{ path: movieDir }] }] } }))
  })
  server.listen(0, '127.0.0.1')
  t.onTestFinished(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())))
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const settings = { movieDir, plexTokenFile, plexApiUrl: new URL(`http://127.0.0.1:${address.port}`) }

  await writeFile(plexTokenFile, 'valid-fixture-token\n', { mode: 0o600 })
  assert.deepEqual(await checkPlexLibrary(settings), ['Plex', true])
  const mismatched = await checkPlexLibrary({ ...settings, movieDir: path.join(projectDir, 'other-movies') })
  assert.equal(mismatched[1], false)
  assert.ok(mismatched[2])
  assert.match(mismatched[2], /using the same path/)
  await writeFile(plexTokenFile, 'invalid-fixture-token\n')
  const unauthorized = await checkPlexLibrary(settings)
  assert.equal(unauthorized[1], false)
  assert.ok(unauthorized[2])
  assert.match(unauthorized[2], /PLEX_TOKEN_FILE/)
})
