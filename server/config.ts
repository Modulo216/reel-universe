import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import manifest from '../package.json' with { type: 'json' }
import { clearanceThresholdSchema, configEnvSchema, httpEndpointSchema, httpOriginSchema } from './schemas/config.ts'

export const APP_VERSION = manifest.version
export const PROJECT_ROOT = fileURLToPath(new URL('../', import.meta.url))
export const CONFIG_FILE = 'config/reel.env'
export const WEBOS_DOWNLOAD_PATH = '/downloads/reel-universe.ipk'
export const WEBOS_PACKAGE_FILE = path.join(PROJECT_ROOT, 'packages', path.basename(WEBOS_DOWNLOAD_PATH))
export const DEFAULT_PLEX_TOKEN_FILE = 'config/plex-token'

function readOptionalFile(file: string) {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return ''
    throw error
  }
}

function httpUrl(value: string, key: string, { originOnly = false } = {}) {
  const result = (originOnly ? httpOriginSchema : httpEndpointSchema).safeParse(value)
  if (!result.success) {
    throw new Error(`${key} must be an HTTP or HTTPS URL without credentials${originOnly ? ' or a path' : ''}.`)
  }
  return result.data
}

function containedBy(parent: string, child: string) {
  const relative = path.relative(parent, child)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

export function readConfig({ projectDir = PROJECT_ROOT, env = process.env } = {}) {
  const configFile = path.resolve(projectDir, CONFIG_FILE)
  const settings = configEnvSchema.safeParse({ ...parseEnv(readOptionalFile(configFile)), ...env })
  if (!settings.success) {
    const key = settings.error.issues[0]?.path[0]
    if (key === 'PORT') throw new Error('PORT must be a number from 1 to 65535.')
    throw new Error(`${String(key)} must be a string.`)
  }
  const values = settings.data
  const settingPath = (value: string | undefined, fallback: string) => path.resolve(projectDir, value || fallback)
  const host = values.HOST || '0.0.0.0'
  const port = values.PORT ?? 8788

  const storageRoot = settingPath(values.REEL_STORAGE_ROOT, '/storage')
  const movieDir = settingPath(values.REEL_MOVIE_DIR, path.join(storageRoot, 'movies'))
  const downloadDir = settingPath(values.REEL_DOWNLOAD_DIR, path.join(storageRoot, 'torrents/complete'))
  if (!containedBy(storageRoot, movieDir) || !containedBy(storageRoot, downloadDir) ||
      containedBy(movieDir, downloadDir) || containedBy(downloadDir, movieDir)) {
    throw new Error('Movie and download folders must be separate directories under the storage mount.')
  }

  const publicHost = values.REEL_PUBLIC_HOST
  const publicAddress = values.REEL_PUBLIC_URL ?? (publicHost ? `http://${publicHost}:${port}` : '')
  const publicUrl = publicAddress ? httpUrl(publicAddress, 'REEL_PUBLIC_URL', { originOnly: true }) : null
  const healthHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host
  const healthAddress = healthHost.includes(':') ? `[${healthHost}]` : healthHost
  const healthUrl = new URL('/api/status', httpUrl(`http://${healthAddress}:${port}`, 'HOST', { originOnly: true }))
  const plexApiUrl = httpUrl(values.PLEX_BASE_URL || 'http://127.0.0.1:32400', 'PLEX_BASE_URL', { originOnly: true })
  const localPlex = ['127.0.0.1', 'localhost', '[::1]'].includes(plexApiUrl.hostname)
  const plexPort = plexApiUrl.port ? `:${plexApiUrl.port}` : ''
  const fallbackPlexPlayback = localPlex && publicUrl ? `${plexApiUrl.protocol}//${publicUrl.hostname}${plexPort}` : plexApiUrl.origin
  const plexPlaybackUrl = httpUrl(values.PLEX_PLAYBACK_URL || fallbackPlexPlayback, 'PLEX_PLAYBACK_URL', { originOnly: true })
  const legacyPlexTokenFile = path.join(homedir(), '.config/reel-relay/plex-token')
  const useLegacyPlexToken = !existsSync(path.resolve(projectDir, DEFAULT_PLEX_TOKEN_FILE)) && existsSync(legacyPlexTokenFile)
  const threshold = (key: 'REEL_CLEAR_SEED_DAYS' | 'REEL_CLEAR_RATIO', legacyFile: string, fallback: number) => {
    const raw = values[key] ?? readOptionalFile(path.resolve(projectDir, 'config', legacyFile)).trim()
    if (raw === '') return fallback
    const result = clearanceThresholdSchema.safeParse(raw)
    return result.success ? result.data : fallback
  }

  return {
    configFile,
    host,
    port,
    publicUrl,
    healthUrl,
    deployHost: values.REEL_DEPLOY_HOST || '',
    storageRoot,
    storageUuid: values.REEL_STORAGE_UUID || '',
    movieDir,
    downloadDir,
    transmissionRpcUrl: httpUrl(values.TRANSMISSION_RPC_URL || 'http://127.0.0.1:9091/transmission/rpc', 'TRANSMISSION_RPC_URL'),
    plexApiUrl,
    plexPlaybackUrl,
    feedConfigPath: settingPath(values.FEED_CONFIG_PATH, 'config/iptorrents-feed-url'),
    plexTokenFile: settingPath(values.PLEX_TOKEN_FILE, useLegacyPlexToken ? legacyPlexTokenFile : DEFAULT_PLEX_TOKEN_FILE),
    tmdbTokenFile: settingPath(values.TMDB_TOKEN_FILE, 'config/tmdb-read-token'),
    ssapCertFile: settingPath(values.LG_SSAP_CERT_FILE, 'certs/lg-tv-ssap.pem'),
    ffprobeBinary: values.FFPROBE_BINARY || '/usr/bin/ffprobe',
    clearSeedDays: threshold('REEL_CLEAR_SEED_DAYS', 'reel-clear-seed-days', 14),
    clearRatio: threshold('REEL_CLEAR_RATIO', 'reel-clear-ratio', 1),
  }
}

export const config = readConfig()
