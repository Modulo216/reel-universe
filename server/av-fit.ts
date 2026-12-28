import type { ReelCertified } from '../shared/api.ts'
import { searchRelevance } from './search-relevance.ts'
import type { ReleaseTitle } from './search-relevance.ts'

const MAX_PREFERRED_GB = 10
const SIZE_BONUS_TARGET_GB = 7
const MIN_CERTIFIED_AV_SCORE = 25
const CERTIFIED_LIMIT = 3
const GIGABYTES_PER_UNIT = {
  KB: 1 / (1024 * 1024),
  MB: 1 / 1024,
  GB: 1,
  TB: 1024,
}

type AvFitRelease = ReleaseTitle & {
  size?: string
  seeders?: number
  publishedAt?: string
}

type RankedRelease<T> = T & {
  avFit?: ReelCertified
}

function has(value: string, pattern: RegExp) {
  return pattern.test(value)
}

export function sizeInGigabytes(value: unknown) {
  const match = String(value || '').trim().match(/([\d.]+)\s*(KB|MB|GB|TB)\b/i)
  if (!match) return null

  const amount = Number.parseFloat(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return null

  const unit = match[2].toUpperCase() as keyof typeof GIGABYTES_PER_UNIT
  return amount * GIGABYTES_PER_UNIT[unit]
}

export function analyzeAvFit(item: Pick<AvFitRelease, 'title' | 'size'>) {
  const title = String(item.title || '').toUpperCase()
  const sizeGb = sizeInGigabytes(item.size)
  let score = 0
  let blocked = false
  let resolution = ''
  let video = ''
  let picture = ''
  let audio = ''

  if (has(title, /\b(?:2160P|4K|UHD)\b/)) {
    score += 30
    resolution = '4K'
  } else if (has(title, /\b1080P\b/)) {
    score += 22
    resolution = '1080p'
  } else if (has(title, /\b720P\b/)) {
    score += 10
    resolution = '720p'
  } else if (has(title, /\b(?:480P|SD)\b/)) {
    score -= 10
  }

  if (has(title, /\b(?:X265|H[ ._-]?265|HEVC)\b/)) {
    score += 22
    video = 'HEVC'
  } else if (has(title, /\bAV1\b/)) {
    score += 20
    video = 'AV1'
  } else if (has(title, /\b(?:X264|H[ ._-]?264|AVC)\b/)) {
    score += 14
    video = 'H.264'
  } else if (has(title, /\b(?:XVID|DIVX)\b/)) {
    score -= 25
  }

  if (has(title, /\b(?:DOLBY[ ._-]?VISION|DOVI|DV)\b/)) {
    score += 14
    picture = 'Dolby Vision'
  } else if (has(title, /\bHDR10\+/)) {
    score -= 3
  } else if (has(title, /\bHDR10(?!\+)\b/)) {
    score += 10
    picture = 'HDR10'
  } else if (has(title, /\bHDR\b/)) {
    score += 7
    picture = 'HDR'
  } else if (has(title, /\bHLG\b/)) {
    score += 6
    picture = 'HLG'
  }

  const hasAtmos = has(title, /\bATMOS\b/)
  const hasTrueHd = has(title, /\b(?:TRUE[ ._-]?HD|TRUHD|THD)\b/)
  const hasEac3 = has(title, /\b(?:E[ ._-]?AC[ ._-]?3|DDP(?:\d(?:\.\d)?)?|DD\+)(?=$|[^A-Z0-9])/)
  const hasAc3 = has(title, /\b(?:AC[ ._-]?3|DD(?:\d(?:\.\d)?)?)\b/)

  if (hasTrueHd) {
    score -= 45
    blocked = true
    audio = hasAtmos ? 'TrueHD Atmos · Transcode' : 'TrueHD · Transcode'
  } else if (hasEac3) {
    if (hasAtmos) score += 22
    score += hasAtmos ? 12 : 15
    audio = hasAtmos ? 'Dolby Atmos' : 'Dolby Digital Plus'
  } else if (hasAc3) {
    score += 10
    audio = 'Dolby Digital'
  } else if (has(title, /\bAAC(?:\d(?:\.\d)?)?\b/)) {
    score += 5
    audio = 'AAC'
  } else if (hasAtmos) {
    score += 8
    audio = 'Dolby Atmos · Codec unknown'
  }

  const hasDtsHd = has(title, /(?:^|[^A-Z0-9])DTS[ ._-]*HD(?:MA|HRA)?(?![A-Z])/)
  if (hasDtsHd || has(title, /\bDTS[ ._-]?X\b/)) {
    score -= 12
    blocked ||= hasDtsHd
  } else if (has(title, /\bDTS\b/)) {
    score += 2
    if (!audio) audio = 'DTS'
  }

  if (has(title, /\b(?:BLU[ ._-]*RAY(?:[ ._-]*(?:RIP|REMUX))?|BD[ ._-]?RIP)\b/)) score += 20
  else if (has(title, /\bWEB[ ._-]?DL\b/)) score += 18
  else if (has(title, /\bWEB[ ._-]?RIP\b/)) score += 12
  else if (has(title, /\bREMUX\b/)) score += 10
  else if (has(title, /\bHDTV\b/)) score += 4

  if (has(title, /\b(?:CAM|HDCAM|TELESYNC|TELECINE|HDTS|SCREENER|SCR)\b/)) {
    score -= 65
    blocked = true
  }
  if (has(title, /\b3D\b/)) {
    score -= 50
    blocked = true
  }
  if (has(title, /\bPACKS?\b/)) score -= 8

  const preferredSize = sizeGb !== null && sizeGb <= MAX_PREFERRED_GB
  const sizeBonus = preferredSize ? Math.min(sizeGb / SIZE_BONUS_TARGET_GB, 1) : 0
  const signals = [resolution, video, picture, audio, preferredSize ? 'Under 10 GB' : ''].filter(Boolean)
  const eligible = !blocked
    && preferredSize
    && Boolean(resolution)
    && score >= MIN_CERTIFIED_AV_SCORE

  return { eligible, score, sizeBonus, signals, sizeGb }
}

export function rankAvFitResults<T extends AvFitRelease>(items: readonly T[], query = ''): RankedRelease<T>[] {
  const { scores, year } = searchRelevance(query, items)
  const ranked = items
    .map((item, index) => ({
      item,
      index,
      analysis: analyzeAvFit(item),
      relevance: scores[index],
      publishedAtMs: Date.parse(item.publishedAt ?? '') || 0,
    }))
    .sort((left, right) => right.relevance - left.relevance
      || Number(right.analysis.eligible) - Number(left.analysis.eligible)
      || right.analysis.score - left.analysis.score
      || right.analysis.sizeBonus - left.analysis.sizeBonus
      || Number(right.item.seeders || 0) - Number(left.item.seeders || 0)
      || right.publishedAtMs - left.publishedAtMs
      || left.index - right.index)

  const certified: RankedRelease<T>[] = []
  const remaining: T[] = []
  const results = ranked.map(({ item, analysis }) => {
    if (!analysis.eligible || certified.length >= CERTIFIED_LIMIT) {
      remaining.push(item)
      return item
    }
    const pick: RankedRelease<T> = {
      ...item,
      avFit: { rank: certified.length + 1, label: 'Reel Certified', signals: analysis.signals },
    }
    certified.push(pick)
    return pick
  })
  return year ? results : [...certified, ...remaining]
}
