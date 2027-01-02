<script setup lang="ts">
import { computed } from 'vue'
import type { RadarLibraryMatchesResponse } from '../../shared/api.ts'

type LibraryMatch = RadarLibraryMatchesResponse['playbackMatches'][number]
type WarningMatch = Omit<LibraryMatch, 'id'> & { id?: string }

const props = defineProps<{
  searchQuery: string | null
  searchMatches: WarningMatch[]
  libraryMatches: string[]
  playingMatchId: string
  adding: boolean
}>()

const emit = defineEmits<{
  play: [id: string, filename: string, target: EventTarget | null]
  continue: []
  cancel: []
  'add-anyway': []
}>()

const isSearch = computed(() => props.searchQuery !== null)
</script>

<template>
  <section
    class="detail-modal"
    role="dialog"
    aria-modal="true"
    aria-labelledby="detail-title"
    tabindex="-1"
  >
    <div class="detail-content library-warning" :class="{ 'search-warning': isSearch }">
      <h2 id="detail-title">Possible duplicate</h2>
      <p v-if="isSearch">Files in your movie library match “{{ searchQuery }}”.</p>
      <p v-else>These titles in your movie library look similar to this release.</p>
      <ul v-if="isSearch" class="search-match-list" data-search-warning-list>
        <li v-for="match in searchMatches" :key="match.id || match.filename" class="search-match-row">
          <div class="search-match-name">
            <span>{{ match.filename }}</span>
            <small v-if="match.folder">{{ match.folder }}</small>
          </div>
          <button
            v-if="match.id"
            class="transmission-button search-match-play reel-control"
            data-search-warning-action
            type="button"
            :aria-label="`Play ${match.filename} in Plex`"
            :aria-busy="playingMatchId === match.id"
            :disabled="Boolean(playingMatchId)"
            @click="emit('play', match.id, match.filename, $event.currentTarget)"
          >{{ playingMatchId === match.id ? 'Opening Plex…' : '▶ Play in Plex' }}</button>
        </li>
      </ul>
      <ul v-else>
        <li v-for="filename in libraryMatches" :key="filename">{{ filename }}</li>
      </ul>
      <div v-if="isSearch" class="library-warning-actions">
        <button class="transmission-button reel-control" data-search-warning-close data-search-warning-action type="button" @click="emit('continue')">Continue to results</button>
      </div>
      <div v-else class="library-warning-actions">
        <button class="transmission-button library-cancel reel-control" data-library-cancel type="button" @click="emit('cancel')">Cancel</button>
        <button class="transmission-button reel-control" data-library-confirm type="button" :disabled="adding" @click="emit('add-anyway')">Add anyway</button>
      </div>
    </div>
  </section>
</template>

<style scoped src="../styles/radar-dialog.css"></style>
<style scoped src="../styles/radar-duplicate-warning.css"></style>
