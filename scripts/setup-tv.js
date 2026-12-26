import { mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  discoverPlaybackTvs, isPlaybackDeviceId, MAX_PLAYBACK_DEVICE_ID_LENGTH, PLAYBACK_DEVICES_FILE,
  readPlaybackDevices, validatePlaybackDevices,
} from '../server/playback-devices.js'
import { plexRequest } from '../server/plex-playback.js'

async function appendDevices(file, additions) {
  const directory = path.dirname(file)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const lockFile = `${file}.lock`
  const lock = await open(lockFile, 'wx', 0o600).catch((error) => {
    if (error.code === 'EEXIST') throw new Error('Another TV setup is saving this configuration. Try again once it finishes.')
    throw error
  })
  try {
    const devices = await readPlaybackDevices(file)
    validatePlaybackDevices(devices)
    const updated = [...devices, ...additions]
    validatePlaybackDevices(updated)
    const staging = await mkdtemp(path.join(directory, '.playback-tvs-'))
    try {
      const stagedFile = path.join(staging, 'playback-tvs.json')
      await writeFile(stagedFile, `${JSON.stringify(updated, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      await rename(stagedFile, file)
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  } finally {
    await lock.close()
    await rm(lockFile, { force: true })
  }
}

function suggestTvId(name, usedIds) {
  const slug = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'lg-tv'
  let id = slug.slice(0, MAX_PLAYBACK_DEVICE_ID_LENGTH).replace(/-$/, '')
  for (let index = 2; usedIds.has(id); index += 1) {
    const suffix = `-${index}`
    id = slug.slice(0, MAX_PLAYBACK_DEVICE_ID_LENGTH - suffix.length).replace(/-$/, '') + suffix
  }
  return id
}

export async function registerPlaybackTvs(tvs, {
  ask, log = console.log, file = fileURLToPath(PLAYBACK_DEVICES_FILE),
}) {
  const existing = await readPlaybackDevices(file)
  validatePlaybackDevices(existing)
  const additions = []
  const usedIds = new Set(existing.map(({ id }) => id))

  for (const { name, address, mac, plexClientId } of tvs) {
    const displayName = typeof name === 'string' ? name.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 96) : ''
    log(`\nFound ${displayName || 'LG TV'} at ${address}.`)
    const known = [...existing, ...additions].find((device) => (
      device.mac.toLowerCase() === mac || device.plexClientId.toLowerCase() === plexClientId.toLowerCase()
    ))
    if (known) {
      const sameTv = known.mac.toLowerCase() === mac && known.plexClientId.toLowerCase() === plexClientId.toLowerCase()
      log(sameTv ? `Already registered as ${known.id}.` : `The MAC or Plex client is already registered under ${known.id}. Review playback-tvs.json before adding it.`)
      continue
    }

    const suggestedId = suggestTvId(displayName, usedIds)
    const askForId = async () => (await ask(`TV ID [${suggestedId}] (Enter to accept, - to skip) › `)).trim().toLowerCase() || suggestedId
    let id = await askForId()
    while (id !== '-' && (!isPlaybackDeviceId(id) || usedIds.has(id))) {
      log(`Use a unique ID with up to ${MAX_PLAYBACK_DEVICE_ID_LENGTH} lowercase letters, digits, or hyphens. Start with a letter or digit.`)
      id = await askForId()
    }
    if (id === '-') continue

    additions.push({ id, mac, plexClientId })
    usedIds.add(id)
  }

  if (additions.length) await appendDevices(file, additions)
  return additions.length
}

async function main() {
  if (!stdin.isTTY) throw new Error('Run npm run setup:tv in an interactive terminal on the Reel Universe server.')
  console.log('Looking for LG TVs with Plex open…')
  const payload = await plexRequest('/clients')
  const tvs = await discoverPlaybackTvs([payload?.MediaContainer?.Server ?? []].flat())
  if (!tvs.length) throw new Error('No LG TVs could be matched to an active Plex client. Open the native Plex app on a TV on the same IPv4 LAN, then try again.')

  const terminal = createInterface({ input: stdin, output: stdout })
  const cancelled = new AbortController()
  terminal.on('SIGINT', () => cancelled.abort())
  try {
    const added = await registerPlaybackTvs(tvs, { ask: (prompt) => terminal.question(prompt, { signal: cancelled.signal }) })
    if (added) console.log(`\nSaved ${added} TV${added === 1 ? '' : 's'} to config/playback-tvs.json. Accept LG’s connection prompt the first time you use Play in Plex.`)
    else console.log('\nNo TVs added.')
  } finally {
    terminal.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.name === 'AbortError' ? 'TV setup cancelled.' : error.message)
    process.exitCode = error.name === 'AbortError' ? 130 : 1
  })
}
