import { normalizeTitle } from './movie-library.js'

const EXACT_TITLE = 2
const LEADING_TAGS = new Set(['req', 'english', 'turkish', 'french', 'spanish', 'german', 'italian', 'hindi', 'dual', 'multi'])
const FORMAT = /\s(?:m?\d{3,4}[pi]|4k|uhd|blu ?ray(?:rip)?|b[dr]rip|dvd(?:rip)?|web ?(?:dl|rip)|hdtv|remux|[xh] ?26[45]|hevc|av1|avc|xvid|hdr10?|dolby vision|(?:8|10) ?bit|aac|eac3|truehd|dts(?:hd)?)(?=\s|$)/
const EDITION_SUFFIX = /(?: (?:remastered|repack\d*|proper\d*|extended(?: cut| edition)?|directors cut|theatrical(?: cut| edition)?|uncut|3d))+$/
const RELEASE_YEAR = /\s((?:18|19|20)\d{2})(?=\s|$)/g
const YEAR_RANGE = /\b((?:18|19|20)\d{2})\s*[-–—/]\s*((?:18|19|20)\d{2})\b/
const BRACKETED_YEAR = /(?:\((?:18|19|20)\d{2}\)|\[(?:18|19|20)\d{2}\])\s*$/
const ROMAN_NUMBERS = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9' }

function comparableTitle(title) {
  return title.trim()
    .replace(/^(?:the|an|a)\s+/, '')
    .replace(/ (ii|iii|iv|v|vi|vii|viii|ix)$/, (_, roman) => ` ${ROMAN_NUMBERS[roman]}`)
}

function parseTitle(raw) {
  const name = raw.replace(/^\[([^\]]+)\]\s*/, (tag, label) => (
    normalizeTitle(label).split(' ').every((word) => LEADING_TAGS.has(word)) ? '' : tag
  ))
  const [stem] = normalizeTitle(name).split(FORMAT, 1)
  const lastReleaseYear = new Date().getFullYear() + 1
  const range = name.match(YEAR_RANGE)
  const isCollection = Boolean(range && Number(range[1]) < Number(range[2]) && Number(range[2]) <= lastReleaseYear)
  // Release names usually put the year before edition and format tags.
  const year = isCollection ? null : [...stem.matchAll(RELEASE_YEAR)]
    .findLast((match) => Number(match[1]) <= lastReleaseYear)
  const title = year ? stem.slice(0, year.index) : stem
  return {
    title: comparableTitle(title.replace(EDITION_SUFFIX, '')),
    year: year?.[1] ?? null,
    titleWithYear: comparableTitle(stem),
    isCollection,
  }
}

function sameTitle(left, right) {
  return left.replace(/ /g, '') === right.replace(/ /g, '')
}

function titleMatch(query, candidate) {
  if (!query || !candidate) return 0
  if (sameTitle(query, candidate)) return EXACT_TITLE
  return Number(` ${candidate} `.includes(` ${query} `))
}

export function searchRelevance(query, items) {
  const search = parseTitle(query)
  const releases = items.map(({ title, category }) => {
    const entry = parseTitle(String(title || ''))
    return { ...entry, isCollection: entry.isCollection || /\bpacks?\b/i.test(category || '') }
  })

  // A bare year-like number can be part of the title, such as Wonder Woman 1984.
  if (search.year && !BRACKETED_YEAR.test(query)
    && !releases.some((release) => !release.isCollection && release.year === search.year && sameTitle(release.title, search.title))
    && releases.some((release) => !release.isCollection && release.year && sameTitle(release.title, search.titleWithYear))) {
    search.title = search.titleWithYear
    search.year = null
  }

  return releases.map(({ title, year, isCollection }) => {
    const match = titleMatch(search.title, title)
    const rank = isCollection ? Math.min(match, EXACT_TITLE - 1) : match
    if (!search.year || !rank) return rank
    const yearRank = year === search.year ? 2 : Number(!year)
    return yearRank * EXACT_TITLE + rank
  })
}
