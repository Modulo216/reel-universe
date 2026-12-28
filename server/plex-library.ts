import path from 'node:path'
import { MOVIE_DIR } from './movie-library.ts'
import { isPlexPosterPath, plexRequest } from './plex-playback.ts'
import { plexIndexPageSchema, plexMetadataListSchema, plexSectionsResponseSchema } from './schemas/plex.ts'
import type { PlexSection } from './schemas/plex.ts'

export type PlexMediaVersion = {
  ratingKey: string | null
  mediaIndex: number
  offset: number | null
  title?: string | null
  year?: number | string | null
  posterPath: string | null
}

export type PlexState = {
  configured: boolean
  scanning: boolean
  indexedPaths: Map<string, PlexMediaVersion>
} & (
  | { online: true; libraryKey: string; libraryTitle: string; error: null }
  | { online: false; libraryKey: null; libraryTitle: null; error: string }
)

let plexCache: { expiresAt: number; value: PlexState | null } = { expiresAt: 0, value: null }

export function invalidatePlexCache() {
  plexCache = { expiresAt: 0, value: null }
}

export function parsePlexSections(payload: unknown) {
  const parsed = plexSectionsResponseSchema.safeParse(payload)
  return parsed.success ? parsed.data.MediaContainer.Directory.filter((section) => section !== null) : []
}

export function findPlexLibraryForFolder(sections: readonly PlexSection[], folder: string) {
  return sections.find((section) => section.Location.some((location) => (
    location && path.resolve(location.path) === folder
  )))
}

export function indexPlexMedia(indexedPaths: Map<string, PlexMediaVersion>, metadata: unknown) {
  const entries = plexMetadataListSchema.parse(metadata)
  for (const item of entries) {
    if (!item) continue
    const ratingKey = String(item.ratingKey ?? '')
    const posterPath = isPlexPosterPath(item.thumb) && item.thumb.split('/')[3] === ratingKey ? item.thumb : null
    for (const [mediaIndex, media] of item.Media.entries()) {
      if (!media) continue
      let offset: number | null = 0
      for (const part of media.Part) {
        if (typeof part?.file === 'string' && path.isAbsolute(part.file)) {
          indexedPaths.set(path.resolve(part.file), {
            ratingKey: /^\d+$/.test(ratingKey) ? ratingKey : null,
            mediaIndex,
            offset,
            title: item.title,
            year: item.year,
            posterPath,
          })
        }
        const duration = Number(part?.duration)
        offset = offset !== null && Number.isFinite(duration) && duration > 0 ? offset + duration : null
      }
    }
  }
  return entries.length
}

async function getPlexIndexedPaths(sectionKey: string | number) {
  const indexedPaths = new Map<string, PlexMediaVersion>()
  const pageSize = 200
  let start = 0

  for (let page = 0; page < 50; page += 1) {
    const payload = await plexRequest(`/library/sections/${sectionKey}/all`, {
      query: { 'X-Plex-Container-Start': start, 'X-Plex-Container-Size': pageSize },
    })
    const result = plexIndexPageSchema.safeParse(payload)
    if (!result.success) throw new Error('Plex returned invalid library metadata.')
    const container = result.data.MediaContainer
    const count = indexPlexMedia(indexedPaths, container.Metadata)
    const total = Number(container.totalSize ?? container.size ?? count)
    start += count
    if (count === 0 || start >= total) break
  }

  return indexedPaths
}

export async function getPlexState({ force = false } = {}): Promise<PlexState> {
  const cached = plexCache
  if (!force && cached.value && cached.expiresAt > Date.now()) return cached.value

  let value: PlexState
  try {
    const sections = parsePlexSections(await plexRequest('/library/sections'))
    const section = findPlexLibraryForFolder(sections, MOVIE_DIR)
      || sections.find((candidate) => candidate.type === 'movie')
    if (section?.key == null) throw new Error('No Plex movie library was found.')
    const indexedPaths = await getPlexIndexedPaths(section.key)
    value = {
      configured: true,
      online: true,
      libraryKey: String(section.key),
      libraryTitle: section.title || 'Movies',
      scanning: Boolean(Number(section.refreshing)),
      indexedPaths,
      error: null,
    }
  } catch (error) {
    const configured = !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
    value = {
      configured,
      online: false,
      libraryKey: null,
      libraryTitle: null,
      scanning: false,
      indexedPaths: new Map(),
      error: configured ? (error instanceof Error ? error.message : String(error)) : 'Plex token is not configured.',
    }
  }

  // A lookup that starts before promotion must not repopulate the invalidated cache.
  if (plexCache === cached) plexCache = { expiresAt: Date.now() + 20_000, value }
  return value
}
