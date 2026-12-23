import { readdir } from 'node:fs/promises'
import path from 'node:path'

export const MOVIE_DIR = '/storage/movies'

const VIDEO_EXTENSIONS = new Set(['.avi', '.m4v', '.mkv', '.mov', '.mp4', '.mpeg', '.mpg', '.ts', '.webm', '.wmv'])
const EXTRA_DIR = /^(?:behind the scenes|deleted scenes|extras|featurettes|interviews|samples?|shorts|trailers?)$/i
const RELEASE_TAG = /^(?:\d{3,4}[pi]|4k|uhd|blu-?ray|b[dr]rip|dvd(?:rip)?|hdtv|web(?:dl|rip)|web|remux|hevc|av1|[xh]26[45]|hdr10?|dv|aac|eac3|ddp|truehd)$/i
const EDITION_TAGS = /\b(?:extended(?: cut| edition)?|directors cut|theatrical(?: cut| edition)?|unrated|remastered|special edition|criterion(?: collection)?)$/

function movieTitle(value) {
  const extension = path.extname(value).toLowerCase()
  const stem = VIDEO_EXTENSIONS.has(extension) ? value.slice(0, -extension.length) : value
  const normalized = stem.normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/['’]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  const tokens = normalized.split(' ')
  const releaseStart = tokens.findIndex((word, index) => index > 0 && RELEASE_TAG.test(word))
  let title = tokens.slice(0, releaseStart === -1 ? tokens.length : releaseStart).join(' ')
  title = title.replace(EDITION_TAGS, '').trim()
  const yearMatch = title.match(/\s((?:18|19|20)\d{2})$/)
  // Keep title numbers such as 2049 when no separate release year is present.
  const year = yearMatch && Number(yearMatch[1]) <= new Date().getFullYear() + 1 ? yearMatch[1] : null
  if (year) title = title.slice(0, -yearMatch[0].length)
  title = (title.replace(EDITION_TAGS, '').trim() || title).replace(/^(?:the|an|a)\s+/, '')
  return { title, year }
}

function matchScore(release, candidate) {
  if (!release.title || !candidate.title) return 0
  if (release.year && candidate.year && release.year !== candidate.year) return 0
  if (release.title.replace(/ /g, '') === candidate.title.replace(/ /g, '')) return 2

  const [shorter, longer] = [release.title, candidate.title].sort((a, b) => a.length - b.length)
  if (shorter.length < 8 || !shorter.includes(' ') || !longer.startsWith(`${shorter} `)) return 0
  const suffix = longer.slice(shorter.length + 1)
  return /^(?:\d+|[ivx]{1,4}|part|chapter)(?: |$)/.test(suffix) ? 0 : 1
}

export async function findMovieLibraryMatches(title, { movieDir = MOVIE_DIR, readDirectory = readdir } = {}) {
  const release = movieTitle(title)
  if (!release.title) return []

  const matches = new Map()
  const directories = [movieDir]
  while (directories.length) {
    const directory = directories.pop()
    const entries = await readDirectory(directory, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory() && !EXTRA_DIR.test(entry.name) && !entry.name.startsWith('.')) {
        directories.push(path.join(directory, entry.name))
      }
      const extension = path.extname(entry.name)
      if (!entry.isFile() || !VIDEO_EXTENSIONS.has(extension.toLowerCase())) continue

      const filename = entry.name.slice(0, -extension.length)
      if (EXTRA_DIR.test(filename) || /-(?:sample|trailer|featurette|deleted|interview|scene|short|other)$/i.test(filename)) continue
      const folder = directory === movieDir ? '' : path.basename(directory)
      const candidates = [filename, folder].map((label) => {
        const identity = movieTitle(label)
        return { label, ...identity, score: matchScore(release, identity) }
      })
      // Prefer the file title when it is recognizable, using the folder for generic filenames.
      const [fileMatch, folderMatch] = candidates
      const match = fileMatch.score >= folderMatch.score ? fileMatch : folderMatch
      if (!match.score) continue
      const year = match.year || (match.title === folderMatch.title ? folderMatch.year : null)
      if (release.year && year && release.year !== year) continue
      const key = `${match.title.replace(/ /g, '')}:${year || ''}`
      const existing = matches.get(key)
      if (!existing || match.score > existing.score || (match.score === existing.score && match.label.length < existing.label.length)) {
        matches.set(key, match)
      }
    }
  }

  return [...matches.values()]
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
    .slice(0, 5)
    .map(({ label }) => label)
}
