import { z } from 'zod'

const optionalText = z.string().nullish()

const tmdbSearchResultSchema = z.object({
  id: z.int(),
  title: optionalText,
  original_title: optionalText,
  release_date: optionalText,
  name: optionalText,
  original_name: optionalText,
  first_air_date: optionalText,
  poster_path: optionalText,
  vote_count: z.union([z.number(), z.string()]).nullish(),
})

export type TmdbSearchResult = z.infer<typeof tmdbSearchResultSchema>

export const tmdbSearchResponseSchema = z.object({
  results: z.array(tmdbSearchResultSchema.nullable().catch(null))
    .transform((results) => results.filter((result) => result !== null)),
})
