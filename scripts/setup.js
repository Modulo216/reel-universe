import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, link, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { CONFIG_FILE, LEGACY_PUBLIC_HOST, PROJECT_ROOT, WEBOS_DOWNLOAD_PATH, WEBOS_PACKAGE_FILE, readConfig } from '../server/config.js'
import { validateRecommendedFeedUrl } from '../server/feed.js'
import { findStorageMount } from '../server/storage.js'

const exec = promisify(execFile)

function localLanAddress() {
  const addresses = Object.values(networkInterfaces()).flat().filter((entry) => (
    entry && !entry.internal && entry.family === 'IPv4' && /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(entry.address)
  )).map(({ address }) => address)
  const unique = [...new Set(addresses)]
  return unique.length === 1 ? unique[0] : ''
}

function quotedSetting(value) {
  const quote = ['"', "'", '`'].find((character) => !String(value).includes(character))
  if (!quote || /[\r\n]/.test(value)) throw new Error('Use a single-line value in config/reel.env.')
  return quote + value + quote
}

export async function createSetupConfig({
  projectDir = PROJECT_ROOT, env = process.env, findMount = findStorageMount, lanAddress = localLanAddress,
} = {}) {
  const configPath = path.join(projectDir, CONFIG_FILE)
  if (existsSync(configPath)) return false
  const baseline = readConfig({ projectDir, env })
  const legacy = ['run/reel-universe.log', 'run/reel-universe.pid', 'config/reel-clear-seed-days', 'config/reel-clear-ratio']
    .some((file) => existsSync(path.join(projectDir, file)))
  const address = legacy ? LEGACY_PUBLIC_HOST : lanAddress()
  const uuid = legacy ? baseline.storageUuid : (await findMount(baseline.storageRoot)).uuid
  const defaults = {
    REEL_PUBLIC_HOST: address,
    REEL_STORAGE_UUID: uuid || '',
    PLEX_TOKEN_FILE: legacy ? baseline.plexTokenFile : 'config/plex-token',
  }
  const template = await readFile(new URL('../.env.example', import.meta.url), 'utf8')
  const content = template.replace(/^(?:# )?([A-Z][A-Z0-9_]*)=.*$/gm, (line, key) => {
    const value = env[key] ?? defaults[key]
    return value === undefined ? line : `${key}=${quotedSetting(value)}`
  })

  await mkdir(path.dirname(configPath), { recursive: true })
  try {
    await writeFile(configPath, content, { flag: 'wx', mode: 0o600 })
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
}

export async function checkHardLinks(downloadDir, movieDir) {
  const [source, destination] = await Promise.all([realpath(downloadDir), realpath(movieDir)])
  if (source !== downloadDir || destination !== movieDir) throw new Error('Use real movie and download directory paths.')
  const scratch = []
  try {
    scratch.push(await mkdtemp(path.join(source, '.reel-setup-')))
    scratch.push(await mkdtemp(path.join(destination, '.reel-setup-')))
    const file = path.join(scratch[0], 'check')
    await writeFile(file, '', { flag: 'wx', mode: 0o600 })
    await link(file, path.join(scratch[1], 'check'))
  } finally {
    await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })))
  }
}

async function privateFile(file) {
  const info = await stat(file).catch(() => null)
  return Boolean(info?.isFile() && info.size && (info.mode & 0o777) === 0o600)
}

async function checkFeed(file) {
  if (!(await privateFile(file))) return false
  try {
    return Boolean(validateRecommendedFeedUrl(await readFile(file, 'utf8')))
  } catch {
    return false
  }
}

async function runChecks(settings) {
  const storage = await findStorageMount(settings.storageRoot)
  const mounted = Boolean(settings.storageUuid && storage.uuid === settings.storageUuid)
  const checks = await Promise.all([
    Promise.resolve(['Node.js', true, process.version]),
    Promise.resolve(['LAN address', Boolean(settings.publicUrl), settings.publicUrl?.origin || 'Set REEL_PUBLIC_HOST to the Pi hostname or address.']),
    exec(settings.ffprobeBinary, ['-version'], { timeout: 2_000 })
      .then(() => ['ffprobe', true], () => ['ffprobe', false, 'Install ffmpeg or set FFPROBE_BINARY.']),
    Promise.resolve(['Storage mount', mounted, mounted ? settings.storageRoot : 'Mount the drive and verify REEL_STORAGE_ROOT and REEL_STORAGE_UUID.']),
    mounted ? checkHardLinks(settings.downloadDir, settings.movieDir)
      .then(() => ['Relay hard links', true], () => ['Relay hard links', false, 'Check that both configured folders are writable and share a filesystem.'])
      : Promise.resolve(['Relay hard links', null, 'Check the storage mount first.']),
    checkFeed(settings.feedConfigPath).then((valid) => ['IPTorrents feed', valid, valid ? undefined : 'Check the Recommended download RSS URL and file mode 600, or run scripts/install-feed-url.sh.']),
    transmissionResponds(settings.transmissionRpcUrl).then((valid) => ['Transmission RPC', valid, valid ? undefined : 'Check TRANSMISSION_RPC_URL and the Transmission service.']),
    plexLibraryAccessible(settings).then((valid) => ['Plex', valid, valid ? undefined : 'Check PLEX_BASE_URL and whether the token in PLEX_TOKEN_FILE can access the Plex library.']),
    privateFile(settings.tmdbTokenFile).then((valid) => ['TMDB token', valid || null, valid ? undefined : 'Optional for Radar artwork. Store it in a private file with mode 600.']),
  ])
  for (const [label, valid, detail] of checks) {
    const status = valid === null ? 'SKIP' : valid ? 'OK' : 'CHECK'
    console.log(`${status.padEnd(5)} ${label}${detail ? ` · ${detail}` : ''}`)
  }
  return checks.every(([, valid]) => valid !== false)
}

async function transmissionResponds(url) {
  const headers = { 'Content-Type': 'application/json' }
  const request = () => fetch(url, {
    method: 'POST', headers, body: JSON.stringify({ method: 'session-get' }),
    redirect: 'error', signal: AbortSignal.timeout(3_000),
  })
  try {
    let response = await request()
    if (response.status === 409) {
      const session = response.headers.get('x-transmission-session-id')
      await response.body?.cancel()
      if (!session) return false
      headers['X-Transmission-Session-Id'] = session
      response = await request()
    }
    if (response.ok) return (await response.json()).result === 'success'
    await response.body?.cancel()
  } catch {}
  return false
}

export async function plexLibraryAccessible(settings) {
  if (!(await privateFile(settings.plexTokenFile))) return false
  try {
    const token = (await readFile(settings.plexTokenFile, 'utf8')).trim()
    if (!token) return false
    const response = await fetch(new URL('/library/sections', settings.plexApiUrl), {
      headers: { 'X-Plex-Token': token }, redirect: 'error', signal: AbortSignal.timeout(3_000),
    })
    await response.body?.cancel()
    return response.ok
  } catch {
    return false
  }
}

async function prepareWebOs(output, publicUrl) {
  if (!publicUrl) throw new Error('Set REEL_PUBLIC_URL to the Pi address before preparing a webOS launcher.')
  if (/["'&<>]/.test(publicUrl.hostname)) throw new Error('Use a valid hostname or IP address for the webOS launcher.')
  const source = path.join(PROJECT_ROOT, 'webos')
  const destination = path.resolve(output)
  if (destination.startsWith(source + path.sep)) throw new Error('Choose an output directory outside the source webos folder.')
  const html = await readFile(path.join(source, 'index.html'), 'utf8')
  const defaultUrl = `http://${LEGACY_PUBLIC_HOST}:8788/`
  if (!html.includes(defaultUrl)) throw new Error('The webOS launcher template is missing its default URL.')
  await mkdir(path.dirname(destination), { recursive: true })
  await mkdir(destination)
  await cp(source, destination, { recursive: true })
  await writeFile(path.join(destination, 'index.html'), html.replaceAll(defaultUrl, publicUrl.href))
}

async function packageWebOs({ configFile, publicUrl }) {
  if (!existsSync(configFile) && !process.env.REEL_PUBLIC_URL && !process.env.REEL_PUBLIC_HOST) {
    throw new Error('Run npm run setup first or set REEL_PUBLIC_HOST to the Pi address.')
  }
  if (!publicUrl) throw new Error('Set REEL_PUBLIC_HOST or REEL_PUBLIC_URL to the Pi address before packaging.')

  const packages = path.dirname(WEBOS_PACKAGE_FILE)
  await mkdir(packages, { recursive: true })
  const staging = await mkdtemp(path.join(packages, '.webos-build-'))
  try {
    const launcher = path.join(staging, 'app')
    await prepareWebOs(launcher, publicUrl)
    try {
      await exec('ares-package', ['-o', staging, launcher], { timeout: 30_000 })
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Install the LG webOS CLI on the Pi with npm install -g @webos-tools/cli.')
      throw error
    }

    const outputs = (await readdir(staging, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith('.ipk'))
    if (outputs.length !== 1) throw new Error('ares-package did not produce a single .ipk.')
    const candidate = path.join(staging, outputs[0].name)
    if (!(await stat(candidate)).size) throw new Error('ares-package produced an empty .ipk.')
    await rename(candidate, WEBOS_PACKAGE_FILE)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
  console.log(`Built ${WEBOS_PACKAGE_FILE}`)
  console.log(`Download on your Mac at ${new URL(WEBOS_DOWNLOAD_PATH, publicUrl).href}`)
}

async function main() {
  const { values } = parseArgs({ options: {
    check: { type: 'boolean' }, 'webos-output': { type: 'string' }, 'webos-package': { type: 'boolean' },
  } })
  if (values['webos-package']) {
    await packageWebOs(readConfig())
    return
  }
  if (values['webos-output']) {
    const { publicUrl } = readConfig()
    const output = path.resolve(values['webos-output'])
    await prepareWebOs(output, publicUrl)
    console.log(`Prepared a webOS launcher in ${output} for ${publicUrl.origin}.`)
    return
  }
  const created = values.check ? false : await createSetupConfig()
  const settings = readConfig()
  if (created) console.log(`Created ${settings.configFile}.`)
  else if (existsSync(settings.configFile)) console.log(`Using existing ${settings.configFile}.`)
  else console.log('Checking the current environment and legacy defaults.')
  if (!(await runChecks(settings))) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
