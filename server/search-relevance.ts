import { normalizeTitle } from './movie-library.ts'

const EXACT_TITLE = 4
const LEADING_TAGS = new Set(['req', 'english', 'turkish', 'french', 'spanish', 'german', 'italian', 'hindi', 'dual', 'multi'])
const FORMAT = /\s(?:m?\d{3,4}[pi]|4k|uhd|blu ?ray(?:rip)?|b[dr]rip|dvd(?:rip)?|web ?(?:dl|rip)|hdtv|remux|[xh] ?26[45]|hevc|av1|avc|xvid|hdr10?|dolby vision|(?:8|10) ?bit|aac|eac3|truehd|dts(?:hd)?)(?=\s|$)/
const EDITION_SUFFIX = /(?: (?:remastered|repack\d*|proper\d*|extended(?: cut| edition)?|directors cut|theatrical(?: cut| edition)?|uncut|3d))+$/
const RELEASE_YEAR = /\s((?:18|19|20)\d{2})(?=\s|$)/g
const YEAR_RANGE = /\b((?:18|19|20)\d{2})\s*[-–—/]\s*((?:18|19|20)\d{2})\b/
const BRACKETED_YEAR = /(?:\((?:18|19|20)\d{2}\)|\[(?:18|19|20)\d{2}\])\s*$/
const ROMAN_NUMBERS = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9' }

export type ReleaseTitle = { title?: string; category?: string }

function literalTitle(title: string) {
  return title.trim()
    .replace(/ (ii|iii|iv|v|vi|vii|viii|ix)$/, (_, roman: keyof typeof ROMAN_NUMBERS) => ` ${ROMAN_NUMBERS[roman]}`)
}

export function comparableTitle(title: string) {
  return literalTitle(title).replace(/^(?:the|an|a)\s+/, '')
}

export function parseTitle(raw: string, { television = false } = {}) {
  const name = raw.replace(/^\[([^\]]+)\]\s*/, (tag, label: string) => (
    normalizeTitle(label).split(' ').every((word) => LEADING_TAGS.has(word)) ? '' : tag
  ))
  const [formattedStem] = normalizeTitle(name).split(FORMAT, 1)
  const [stem] = television
    ? formattedStem.split(/\s(?:s\d{1,3}(?:e\d{1,4})*|\d{1,3}x\d{1,4}|season \d{1,3})(?=\s|$)/, 1)
    : [formattedStem]
  const lastReleaseYear = new Date().getFullYear() + 1
  const range = name.match(YEAR_RANGE)
  const isCollection = Boolean(range && Number(range[1]) < Number(range[2]) && Number(range[2]) <= lastReleaseYear)
  // Release names usually put the year before edition and format tags.
  const year = isCollection ? null : [...stem.matchAll(RELEASE_YEAR)]
    .findLast((match) => Number(match[1]) <= lastReleaseYear)
  const title = (year ? stem.slice(0, year.index) : stem).replace(EDITION_SUFFIX, '')
  return {
    title: comparableTitle(title),
    lookupTitle: title,
    year: year?.[1] ?? null,
    titleWithYear: comparableTitle(stem),
    isCollection,
  }
}

export function sameTitle(left: string, right: string) {
  return left.replace(/ /g, '') === right.replace(/ /g, '')
}

type ParsedTitle = ReturnType<typeof parseTitle>

function titleMatch(search: ParsedTitle, release: ParsedTitle) {
  if (!search.title || !release.title) return 0
  if (sameTitle(literalTitle(search.lookupTitle), literalTitle(release.lookupTitle))) return EXACT_TITLE
  if (sameTitle(search.title, release.title)) return 3
  if (release.title.startsWith(`${search.title} `) && /^\d{1,2}(?: |$)/.test(release.title.slice(search.title.length + 1))) return 2
  return Number(` ${release.title} `.includes(` ${search.title} `))
}

export function searchRelevance(query: string, items: readonly ReleaseTitle[]) {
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
    search.lookupTitle = search.titleWithYear
    search.year = null
  }

  const scores = releases.map((release) => {
    const { year, isCollection } = release
    const match = titleMatch(search, release)
    const rank = isCollection ? Math.min(match, 1) : match
    if (!search.year || !rank) return rank
    const yearRank = year === search.year ? 2 : Number(!year)
    return yearRank * EXACT_TITLE + rank
  })
  return { scores, year: search.year }
}
