import type { Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { config } from './config.ts'

export const MOVIE_DIR = config.movieDir

const VIDEO_EXTENSIONS = new Set(['.avi', '.m2ts', '.m4v', '.mkv', '.mov', '.mp4', '.mpeg', '.mpg', '.ts', '.webm', '.wmv'])
const EXTRA_DIR = /^(?:behind the scenes|deleted scenes|extras|featurettes|interviews|samples?|shorts|trailers?)$/i
const RELEASE_TAG = /^(?:\d{3,4}[pi]|4k|uhd|blu-?ray|b[dr]rip|dvd(?:rip)?|hdtv|web(?:dl|rip)|web|remux|hevc|av1|[xh]26[45]|hdr10?|dv|aac|eac3|ddp|truehd)$/i
const EDITION_TAGS = /\b(?:extended(?: cut| edition)?|directors cut|theatrical(?: cut| edition)?|unrated|remastered|special edition|criterion(?: collection)?)$/
const MAX_MATCHES = 5

type DirectoryReader = (directory: string, options: { withFileTypes: true }) =>
  Promise<Pick<Dirent, 'name' | 'isFile' | 'isDirectory'>[]>

type MovieLibraryOptions = {
  movieDir?: string
  readDirectory?: DirectoryReader
}

export function normalizeTitle(value: string) {
  return value.normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/['’‘]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function movieTitle(value: string) {
  const extension = path.extname(value).toLowerCase()
  const stem = VIDEO_EXTENSIONS.has(extension) ? value.slice(0, -extension.length) : value
  const normalized = normalizeTitle(stem)
  const tokens = normalized.split(' ')
  const releaseStart = tokens.findIndex((word, index) => index > 0 && RELEASE_TAG.test(word))
  let title = tokens.slice(0, releaseStart === -1 ? tokens.length : releaseStart).join(' ')
  title = title.replace(EDITION_TAGS, '').trim()
  const yearMatch = title.match(/\s((?:18|19|20)\d{2})$/)
  // Keep title numbers such as 2049 when no separate release year is present.
  let year: string | null = null
  if (yearMatch && Number(yearMatch[1]) <= new Date().getFullYear() + 1) {
    year = yearMatch[1]
    title = title.slice(0, -yearMatch[0].length)
  }
  title = (title.replace(EDITION_TAGS, '').trim() || title).replace(/^(?:the|an|a)\s+/, '')
  return { title, year }
}

type MovieTitle = ReturnType<typeof movieTitle>

function matchScore(release: MovieTitle, candidate: MovieTitle) {
  if (!release.title || !candidate.title) return 0
  if (release.year && candidate.year && release.year !== candidate.year) return 0
  if (release.title.replace(/ /g, '') === candidate.title.replace(/ /g, '')) return 2

  const [shorter, longer] = [release.title, candidate.title].sort((a, b) => a.length - b.length)
  if (shorter.length < 8 || !shorter.includes(' ') || !longer.startsWith(`${shorter} `)) return 0
  const suffix = longer.slice(shorter.length + 1)
  return /^(?:\d+|[ivx]{1,4}|part|chapter)(?: |$)/.test(suffix) ? 0 : 1
}

async function* movieFiles(movieDir: string, readDirectory: DirectoryReader, { excludeExtras = false } = {}) {
  const directories = [movieDir]
  for (let directory = directories.pop(); directory !== undefined; directory = directories.pop()) {
    const entries = await readDirectory(directory, { withFileTypes: true })
    for (const entry of entries) {
      // AppleDouble files on the share can have the same video extension as the actual movie.
      if (entry.name.startsWith('.')) continue
      if (entry.isDirectory() && (!excludeExtras || !EXTRA_DIR.test(entry.name))) {
        directories.push(path.join(directory, entry.name))
      }
      const extension = path.extname(entry.name)
      if (!entry.isFile() || !VIDEO_EXTENSIONS.has(extension.toLowerCase())) continue

      const stem = entry.name.slice(0, -extension.length)
      if (excludeExtras && (EXTRA_DIR.test(stem) || /-(?:sample|trailer|featurette|deleted|interview|scene|short|other)$/i.test(stem))) continue
      yield {
        filename: entry.name,
        stem,
        folder: directory === movieDir ? '' : path.basename(directory),
        filePath: path.join(directory, entry.name),
      }
    }
  }
}

export async function findMovieLibraryMatches(
  title: string,
  { movieDir = MOVIE_DIR, readDirectory = readdir }: MovieLibraryOptions = {},
) {
  const release = movieTitle(title)
  if (!release.title) return []

  const matches = new Map<string, MovieTitle & { label: string; score: number }>()
  for await (const { stem, folder } of movieFiles(movieDir, readDirectory, { excludeExtras: true })) {
    const [fileMatch, folderMatch] = [stem, folder].map((label) => {
      const identity = movieTitle(label)
      return { label, ...identity, score: matchScore(release, identity) }
    })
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

  return [...matches.values()]
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
    .slice(0, MAX_MATCHES)
    .map(({ label }) => label)
}

export async function findMovieSearchMatches(
  query: string,
  { movieDir = MOVIE_DIR, readDirectory = readdir }: MovieLibraryOptions = {},
) {
  const needle = normalizeTitle(query).replace(/ /g, '')
  if (!needle) return []

  const matches = []
  for await (const { filename, stem, filePath } of movieFiles(movieDir, readDirectory)) {
    const name = normalizeTitle(filename).replace(/ /g, '')
    if (name.includes(needle)) {
      const exact = name === needle || normalizeTitle(stem).replace(/ /g, '') === needle
      const score = exact ? 2 : Number(name.startsWith(needle))
      matches.push({ filename, filePath, score })
    }
  }

  return matches
    .sort((a, b) => b.score - a.score
      || a.filename.localeCompare(b.filename, undefined, { numeric: true })
      || a.filePath.localeCompare(b.filePath))
    .map(({ filename, filePath }) => ({ filename, filePath }))
}
