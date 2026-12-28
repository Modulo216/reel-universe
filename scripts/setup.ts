import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, link, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { isLauncherVersion, LAUNCHER_VERSION_PARAMETER } from '../shared/webos-launcher.ts'
import { CONFIG_FILE, DEFAULT_PLEX_TOKEN_FILE, PROJECT_ROOT, WEBOS_DOWNLOAD_PATH, WEBOS_PACKAGE_FILE, readConfig } from '../server/config.ts'
import { validateRecommendedFeedUrl } from '../server/feed.ts'
import { findPlexLibraryForFolder, parsePlexSections } from '../server/plex-library.ts'
import { transmissionEnvelopeSchema, transmissionResultSchemas } from '../server/schemas/transmission.ts'
import { findStorageMount } from '../server/storage.ts'

const exec = promisify(execFile)

type Settings = ReturnType<typeof readConfig>
type SetupOptions = {
  projectDir?: string
  env?: NodeJS.ProcessEnv
  findMount?: (root: string) => Promise<{ uuid: string | null }>
  lanAddress?: () => string
}
type SetupCheck = [label: string, passed: boolean | null, detail?: string]

function localLanAddress() {
  const addresses = Object.values(networkInterfaces()).flat().flatMap((entry) => (
    entry && !entry.internal && entry.family === 'IPv4' && /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(entry.address)
      ? [entry.address] : []
  ))
  const unique = [...new Set(addresses)]
  return unique.length === 1 ? unique[0] : ''
}

function quotedSetting(value: string) {
  const quote = ['"', "'", '`'].find((character) => !String(value).includes(character))
  if (!quote || /[\r\n]/.test(value)) throw new Error('Use a single-line value in config/reel.env.')
  return quote + value + quote
}

export async function createSetupConfig({
  projectDir = PROJECT_ROOT, env = process.env, findMount = findStorageMount, lanAddress = localLanAddress,
}: SetupOptions = {}) {
  const configPath = path.join(projectDir, CONFIG_FILE)
  if (existsSync(configPath)) return false
  const baseline = readConfig({ projectDir, env })
  const uuid = baseline.storageUuid || (await findMount(baseline.storageRoot)).uuid
  const tokenPath = path.relative(projectDir, baseline.plexTokenFile)
  const defaults: Record<string, string> = {
    REEL_PUBLIC_HOST: lanAddress(),
    REEL_STORAGE_UUID: uuid || '',
    PLEX_TOKEN_FILE: tokenPath === DEFAULT_PLEX_TOKEN_FILE ? tokenPath : baseline.plexTokenFile,
  }
  const template = await readFile(new URL('../config/reel.env.example', import.meta.url), 'utf8')
  const content = template.replace(/^(?:# )?([A-Z][A-Z0-9_]*)=.*$/gm, (line, key: string) => {
    const value = env[key] ?? defaults[key]
    return value === undefined ? line : `${key}=${quotedSetting(value)}`
  })

  await mkdir(path.dirname(configPath), { recursive: true })
  try {
    await writeFile(configPath, content, { flag: 'wx', mode: 0o600 })
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return false
    throw error
  }
}

export async function checkHardLinks(downloadDir: string, movieDir: string) {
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

async function privateFile(file: string) {
  const info = await stat(file).catch(() => null)
  return Boolean(info?.isFile() && info.size && (info.mode & 0o777) === 0o600)
}

async function checkFeed(file: string) {
  if (!(await privateFile(file))) return false
  try {
    return Boolean(validateRecommendedFeedUrl(await readFile(file, 'utf8')))
  } catch {
    return false
  }
}

async function runChecks(settings: Settings) {
  const storage = await findStorageMount(settings.storageRoot)
  const mounted = Boolean(settings.storageUuid && storage.uuid === settings.storageUuid)
  const pendingChecks: (SetupCheck | Promise<SetupCheck>)[] = [
    ['Node.js', true, process.version],
    ['LAN address', Boolean(settings.publicUrl), settings.publicUrl?.origin || 'Set REEL_PUBLIC_HOST to the server hostname or address.'],
    exec(settings.ffprobeBinary, ['-version'], { timeout: 2_000 })
      .then<SetupCheck, SetupCheck>(() => ['ffprobe', true], () => ['ffprobe', false, 'Install ffmpeg or set FFPROBE_BINARY.']),
    ['Storage mount', mounted, mounted ? settings.storageRoot : 'Mount the drive and verify REEL_STORAGE_ROOT and REEL_STORAGE_UUID.'],
    mounted ? checkHardLinks(settings.downloadDir, settings.movieDir)
      .then<SetupCheck, SetupCheck>(() => ['Relay hard links', true], () => ['Relay hard links', false, 'Check that both configured folders are writable and share a filesystem.'])
      : ['Relay hard links', null, 'Check the storage mount first.'],
    checkFeed(settings.feedConfigPath).then<SetupCheck>((valid) => ['IPTorrents feed', valid, valid ? undefined : `Check that ${settings.feedConfigPath} contains the Recommended Torrents download RSS URL and has file mode 600.`]),
    transmissionResponds(settings.transmissionRpcUrl).then<SetupCheck>((valid) => ['Transmission RPC', valid, valid ? undefined : 'Check TRANSMISSION_RPC_URL and the Transmission service.']),
    checkPlexLibrary(settings),
    privateFile(settings.tmdbTokenFile).then<SetupCheck>((valid) => ['TMDB token', valid || null, valid ? undefined : 'Optional for Radar artwork. Store it in a private file with mode 600.']),
  ]
  const checks = await Promise.all(pendingChecks)
  for (const [label, valid, detail] of checks) {
    const status = valid === null ? 'SKIP' : valid ? 'OK' : 'CHECK'
    console.log(`${status.padEnd(5)} ${label}${detail ? ` · ${detail}` : ''}`)
  }
  return checks.every(([, valid]) => valid !== false)
}

async function transmissionResponds(url: URL) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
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
      headers.set('X-Transmission-Session-Id', session)
      response = await request()
    }
    if (response.ok) {
      const payload = transmissionEnvelopeSchema.safeParse(await response.json())
      return payload.success && payload.data.result === 'success'
        && transmissionResultSchemas['session-get'].safeParse(payload.data.arguments ?? {}).success
    }
    await response.body?.cancel()
  } catch {}
  return false
}

export async function checkPlexLibrary(settings: Pick<Settings, 'movieDir' | 'plexTokenFile' | 'plexApiUrl'>): Promise<SetupCheck> {
  const inaccessible: SetupCheck = ['Plex', false, 'Check PLEX_BASE_URL and whether the token in PLEX_TOKEN_FILE can access the Plex library.']
  if (!(await privateFile(settings.plexTokenFile))) return inaccessible
  try {
    const token = (await readFile(settings.plexTokenFile, 'utf8')).trim()
    if (!token) return inaccessible
    const response = await fetch(new URL('/library/sections', settings.plexApiUrl), {
      headers: { Accept: 'application/json', 'X-Plex-Token': token }, redirect: 'error', signal: AbortSignal.timeout(3_000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return inaccessible
    }
    const section = findPlexLibraryForFolder(parsePlexSections(await response.json()), settings.movieDir)
    if (!section) return ['Plex', false, `Add ${settings.movieDir} to a Plex library using the same path.`]
    return ['Plex', true]
  } catch {
    return inaccessible
  }
}

async function prepareWebOs(destination: string, publicUrl: URL) {
  if (/["'&<>]/.test(publicUrl.hostname)) throw new Error('Use a valid hostname or IP address for the webOS launcher.')
  const source = path.join(PROJECT_ROOT, 'webos')
  const [html, manifest] = await Promise.all([
    readFile(path.join(source, 'index.html'), 'utf8'),
    readFile(path.join(source, 'appinfo.json'), 'utf8'),
  ])
  const { version } = JSON.parse(manifest)
  if (!isLauncherVersion(version)) throw new Error('The webOS launcher manifest needs a valid version.')
  const launchUrl = new URL(publicUrl)
  launchUrl.hash = new URLSearchParams({ [LAUNCHER_VERSION_PARAMETER]: version }).toString()
  const urlPlaceholder = '__REEL_UNIVERSE_URL__'
  if (!html.includes(urlPlaceholder)) throw new Error('The webOS launcher template is missing its URL placeholder.')
  await cp(source, destination, { recursive: true })
  await writeFile(path.join(destination, 'index.html'), html.replaceAll(urlPlaceholder, () => launchUrl.href))
}

async function packageWebOs({ configFile, publicUrl }: Pick<Settings, 'configFile' | 'publicUrl'>) {
  if (!existsSync(configFile) && !process.env.REEL_PUBLIC_URL && !process.env.REEL_PUBLIC_HOST) {
    throw new Error('Run npm run setup first or set REEL_PUBLIC_HOST to the server address.')
  }
  if (!publicUrl) throw new Error('Set REEL_PUBLIC_HOST or REEL_PUBLIC_URL to the server address before packaging.')

  const packages = path.dirname(WEBOS_PACKAGE_FILE)
  await mkdir(packages, { recursive: true })
  const staging = await mkdtemp(path.join(packages, '.webos-build-'))
  try {
    const launcher = path.join(staging, 'app')
    await prepareWebOs(launcher, publicUrl)
    try {
      await exec('ares-package', ['-o', staging, launcher], { timeout: 30_000 })
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        throw new Error('Install the LG webOS CLI on the server with npm install -g @webos-tools/cli.')
      }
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
  console.log(`Download the launcher at ${new URL(WEBOS_DOWNLOAD_PATH, publicUrl).href}`)
}

async function main() {
  const { values } = parseArgs({ options: {
    check: { type: 'boolean' }, 'webos-package': { type: 'boolean' },
  } })
  if (values['webos-package']) {
    await packageWebOs(readConfig())
    return
  }
  const created = values.check ? false : await createSetupConfig()
  const settings = readConfig()
  if (created) console.log(`Created ${settings.configFile}.`)
  else if (existsSync(settings.configFile)) console.log(`Using existing ${settings.configFile}.`)
  else console.log('Checking the current environment and defaults.')
  if (!(await runChecks(settings))) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
