import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { config } from './config.ts'
import { ffprobeSchema } from './schemas/ffprobe.ts'
import type { ProbeStream } from './schemas/ffprobe.ts'

const execFileAsync = promisify(execFile)
const FFPROBE_BINARY = config.ffprobeBinary
const MAX_CONCURRENT_PROBES = 2
const MAX_CACHE_ENTRIES = 250
const REEL_VERIFIED_MAX_BYTES = 10 * 1024 ** 3

const VIDEO_CODECS = new Map([
  ['hevc', 'HEVC'],
  ['h264', 'H.264'],
  ['av1', 'AV1'],
  ['vp9', 'VP9'],
])

const AUDIO_CODECS = new Map([
  ['truehd', 'TrueHD'],
  ['eac3', 'E-AC-3'],
  ['ac3', 'Dolby Digital'],
  ['pcm_s24le', 'PCM'],
  ['pcm_s16le', 'PCM'],
  ['dts', 'DTS'],
  ['aac', 'AAC'],
])

type UnavailableVerification = {
  state: 'unavailable'
  label: 'Verification unavailable'
  summary: string
  warnings: string[]
  durationSeconds?: never
}

export type MediaVerification = ReturnType<typeof analyzeProbe> | UnavailableVerification

type VerificationOptions = {
  probe?: (filePath: string) => Promise<unknown>
  fileStat?: (filePath: string) => Promise<{ size: number; mtimeMs: number }>
}

const cache = new Map<string, { signature: string; result: Promise<MediaVerification> }>()
const probeQueue: (() => Promise<void>)[] = []
let activeProbes = 0

function runWithProbeSlot<T>(task: () => Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    const run = async () => {
      activeProbes += 1
      try {
        resolve(await task())
      } catch (error) {
        reject(error)
      } finally {
        activeProbes -= 1
        probeQueue.shift()?.()
      }
    }

    if (activeProbes < MAX_CONCURRENT_PROBES) void run()
    else probeQueue.push(run)
  })
}

function resolutionLabel(stream?: ProbeStream) {
  const width = Number(stream?.width) || 0
  const height = Number(stream?.height) || 0
  if (width > 1920 || height > 1080) return '4K'
  if (width >= 1920 || height >= 1080) return '1080p'
  if (width >= 1280 || height >= 720) return '720p'
  return height ? `${height}p` : 'Unknown resolution'
}

function bitDepthLabel(pixelFormat: string) {
  if (/12(?:le|be)?$/i.test(pixelFormat) || /p12/i.test(pixelFormat)) return '12-bit'
  if (/10(?:le|be)?$/i.test(pixelFormat) || /p10/i.test(pixelFormat)) return '10-bit'
  return ''
}

function hdrLabel(stream?: ProbeStream) {
  const sideData = JSON.stringify(stream?.side_data_list || [])
  if (/DOVI|Dolby Vision/i.test(sideData)) return 'Dolby Vision'
  if (stream?.color_transfer === 'smpte2084') return 'HDR10'
  if (stream?.color_transfer === 'arib-std-b67') return 'HLG'
  return ''
}

function channelLabel(stream?: ProbeStream) {
  const layout = String(stream?.channel_layout || '').replace(/\(side\)|\(back\)/gi, '')
  if (layout) return layout
  const labels: Partial<Record<number, string>> = {
    1: '1.0',
    2: '2.0',
    6: '5.1',
    8: '7.1',
  }
  return labels[Number(stream?.channels)] || (stream?.channels ? `${stream.channels}ch` : '')
}

function audioMetadataText(stream?: ProbeStream) {
  return [stream?.profile, stream?.tags?.title, ...(stream?.side_data_list || []).map((data) => data.side_data_type)]
    .filter(Boolean)
    .join(' ')
}

export function analyzeProbe(input: unknown, { fileSizeBytes = null }: { fileSizeBytes?: number | null } = {}) {
  const parsed = ffprobeSchema.safeParse(input)
  if (!parsed.success) throw new Error('ffprobe returned invalid media metadata.')
  const probe = parsed.data
  const streams = probe.streams ?? []
  const video = streams.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic)
  const audioStreams = streams.filter((stream) => stream.codec_type === 'audio')
  const audio = audioStreams.find((stream) => Number(stream.disposition?.default) === 1) ?? audioStreams[0]
  const warnings: string[] = []

  const videoCodec = VIDEO_CODECS.get(video?.codec_name ?? '')
  if (!video) warnings.push('No video stream was detected.')
  else if (!videoCodec) warnings.push(`Video codec ${video.codec_name || 'unknown'} may require transcoding.`)
  if (video && (Number(video.width) > 3840 || Number(video.height) > 2160)) {
    warnings.push('Resolution exceeds the 4K display profile.')
  }

  const audioCodec = AUDIO_CODECS.get(audio?.codec_name ?? '')
  if (!audio) warnings.push('No audio stream was detected.')
  else if (!audioCodec) warnings.push(`Audio codec ${audio.codec_name || 'unknown'} may require transcoding.`)
  if (audio?.codec_name === 'truehd') {
    warnings.push('TrueHD may require audio transcoding on your playback device.')
  }
  if (audio?.codec_name === 'dts' && /DTS[ -]?HD|MA|MASTER AUDIO|HIGH RESOLUTION/i.test(audioMetadataText(audio))) {
    warnings.push('DTS-HD may require audio transcoding on your playback device.')
  }

  const resolution = resolutionLabel(video)
  const bitDepth = bitDepthLabel(video?.pix_fmt ?? '')
  const hdr = hdrLabel(video)
  const audioChannels = channelLabel(audio)
  const atmos = /ATMOS/i.test(audioMetadataText(audio))
  const audioLabel = audioCodec || String(audio?.codec_name || '').toUpperCase()
  const qualityChecks = {
    resolution: Boolean(video && (Number(video.width) >= 1920 || Number(video.height) >= 1080)),
    efficientVideo: ['hevc', 'av1'].includes(video?.codec_name ?? ''),
    highBitDepth: Boolean(bitDepth),
    premiumAudio: audio?.codec_name === 'eac3',
    surroundAudio: Number(audio?.channels) >= 6,
    preferredSize: Number(fileSizeBytes) > 0 && Number(fileSizeBytes) <= REEL_VERIFIED_MAX_BYTES,
  }
  const passedChecks = Object.values(qualityChecks).filter(Boolean).length
  const totalChecks = Object.keys(qualityChecks).length
  const isVerified = warnings.length === 0 && passedChecks === totalChecks
  const state: 'review' | 'verified' | 'compatible' = warnings.length ? 'review' : (isVerified ? 'verified' : 'compatible')
  const summary = [
    resolution,
    [videoCodec || String(video?.codec_name || '').toUpperCase(), bitDepth].filter(Boolean).join(' '),
    hdr,
    [audioLabel, atmos ? 'Atmos' : '', audioChannels].filter(Boolean).join(' '),
  ].filter(Boolean).join(' · ')

  return {
    state,
    label: state === 'verified' ? 'Reel Verified' : (state === 'review' ? 'Review media' : 'Compatible'),
    summary,
    durationSeconds: Number.parseFloat(String(probe.format?.duration ?? '')) || null,
    video: video ? {
      codec: videoCodec || video.codec_name || 'unknown',
      profile: video.profile || null,
      resolution,
      width: Number(video.width) || null,
      height: Number(video.height) || null,
      bitDepth: bitDepth || null,
      hdr: hdr || null,
    } : null,
    audio: audio ? {
      codec: audioLabel || 'Unknown',
      profile: audio.profile || null,
      channels: audioChannels || null,
      atmos,
    } : null,
    checks: qualityChecks,
    passedChecks,
    totalChecks,
    warnings,
  }
}

async function runFfprobe(filePath: string): Promise<unknown> {
  const { stdout } = await execFileAsync(FFPROBE_BINARY, [
    '-v', 'error',
    '-show_streams',
    '-show_format',
    '-of', 'json',
    filePath,
  ], {
    timeout: 15_000,
    maxBuffer: 4 * 1024 * 1024,
  })
  return JSON.parse(stdout)
}

export async function verifyMediaFile(
  filePath: string, { probe = runFfprobe, fileStat = stat }: VerificationOptions = {},
): Promise<MediaVerification> {
  let signature
  let fileSizeBytes
  try {
    const stats = await fileStat(filePath)
    fileSizeBytes = stats.size
    signature = `${stats.size}:${stats.mtimeMs}`
  } catch {
    return {
      state: 'unavailable',
      label: 'Verification unavailable',
      summary: 'Media file is unavailable for inspection',
      warnings: ['Media file is unavailable for inspection.'],
    }
  }

  const cached = cache.get(filePath)
  if (cached?.signature === signature) return cached.result

  const result = runWithProbeSlot(async () => analyzeProbe(await probe(filePath), { fileSizeBytes }))
    .catch((error: unknown): UnavailableVerification => {
      // execFile terminates timed-out probes with SIGTERM and no exit code.
      const timedOut = error && typeof error === 'object' && 'killed' in error && error.killed === true
        && 'signal' in error && error.signal === 'SIGTERM' && 'code' in error && error.code === null
      if (timedOut && cache.get(filePath)?.result === result) {
        cache.delete(filePath)
      }
      return {
        state: 'unavailable',
        label: 'Verification unavailable',
        summary: 'ffprobe could not inspect this file',
        warnings: ['ffprobe could not inspect this file.'],
      }
    })

  if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(filePath)) {
    const oldest = cache.keys().next()
    if (!oldest.done) cache.delete(oldest.value)
  }
  cache.set(filePath, { signature, result })
  return result
}
