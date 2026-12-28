<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { ApiError, LibraryItem, LibraryResponse } from '../../shared/api.ts'
import LibraryPoster from '../components/LibraryPoster.vue'
import PlaybackDestinationPicker from '../components/PlaybackDestinationPicker.vue'
import ReelToast from '../components/ReelToast.vue'
import ReelVerifiedSeal from '../components/ReelVerifiedSeal.vue'
import RefreshButton from '../components/RefreshButton.vue'
import ViewSwitcher from '../components/ViewSwitcher.vue'
import { requestPlexPlayback } from '../plex-playback.ts'
import type { PlaybackDestination, Toast, ToastTone } from '../ui-types.ts'
import { arrowDirections, moveViewTab } from '../view-navigation.ts'
import type { ViewName } from '../view-navigation.ts'

const emit = defineEmits<{ navigate: [view: ViewName] }>()
const items = ref<LibraryItem[]>([])
const loading = ref(true)
const refreshing = ref(false)
const plexOnline = ref<boolean | null>(null)
const selected = ref<string | null>(null)
const playing = ref(false)
const destinationChoice = ref<PlaybackDestination | null>(null)
const error = ref('')
const toast = ref<Toast | null>(null)
const csrfToken = ref('')
const clock = ref(new Date())
let loadController: AbortController | undefined
let refreshTimer: number | undefined
let clockTimer: number | undefined
let toastTimer: number | undefined

const selectedItem = computed(() => items.value.find((item) => item.id === selected.value) ?? null)
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const playLabels = {
  ready: 'Play in Plex',
  unpromoted: 'Promote in Relay',
  indexing: 'Waiting for Plex to index',
  offline: 'Plex is offline',
  multipart: 'Open this title in Plex',
}

function fileDetails(item: LibraryItem) {
  const bytes = Number(item.size)
  const duration = Math.round(Number(item.verification?.durationSeconds) / 60)
  return [
    bytes > 0 && `${(bytes / 1024 ** 3).toFixed(2)} GB`,
    duration > 0 && (duration < 60 ? `${duration} min` : `${Math.floor(duration / 60)}h ${duration % 60}m`),
  ].filter(Boolean).join(' · ')
}

function showToast(title: string, message: string, tone: ToastTone = 'success') {
  window.clearTimeout(toastTimer)
  toast.value = { title, message, tone }
  toastTimer = window.setTimeout(() => { toast.value = null }, 7000)
}

async function loadLibrary() {
  if (refreshing.value || playing.value) return
  refreshing.value = true
  error.value = ''
  loadController = new AbortController()
  const { signal } = loadController
  try {
    const response = await fetch('/api/library', { signal })
    const payload: unknown = await response.json().catch(() => ({}))
    if (!response.ok) {
      const { error } = (payload ?? {}) as Partial<ApiError>
      throw new Error(error || 'Reel Library could not complete the request.')
    }
    const library = payload as LibraryResponse
    const active = document.activeElement
    const focusedId = active instanceof HTMLElement ? active.dataset.libraryCard : undefined
    items.value = library.items
    plexOnline.value = library.plexOnline
    csrfToken.value = library.csrfToken
    if (selected.value && !selectedItem.value) {
      closeDetails()
      showToast('Video unavailable', 'This download is no longer seeding.', 'warning')
    }
    if (focusedId && !items.value.some((item) => item.id === focusedId)) {
      await nextTick()
      focus(document.querySelector('[data-library-card]') || document.querySelector('[data-refresh-button]'))
    }
  } catch (loadError) {
    if (!signal.aborted) error.value = loadError instanceof Error ? loadError.message : String(loadError)
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

function focus(element: Element | null | undefined) {
  if (!(element instanceof HTMLElement)) return
  element.focus({ preventScroll: true })
  element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

async function openDetails(item: LibraryItem) {
  selected.value = item.id
  toast.value = null
  await nextTick()
  focus(document.querySelector('[data-library-play]') || document.querySelector('[data-library-close]'))
}

async function closeDetails() {
  if (playing.value) return
  const id = selected.value
  selected.value = null
  await nextTick()
  const card = [...document.querySelectorAll<HTMLElement>('[data-library-card]')].find((element) => element.dataset.libraryCard === id)
  focus(card || document.querySelector('[data-library-card]') || document.querySelector('[data-refresh-button]'))
}

async function playSelected() {
  const item = selectedItem.value
  if (playing.value || item?.playStatus !== 'ready') return
  playing.value = true
  toast.value = null
  try {
    const result = await requestPlexPlayback(item.id, csrfToken.value)
    if (result.status === 'choose-destination') {
      destinationChoice.value = { ...result, id: item.id, title: item.title, csrfToken: csrfToken.value }
      playing.value = false
      return
    }
    await finishPlayback('Sent to Plex', item.title)
  } catch (requestError) {
    showToast('Playback failed', requestError instanceof Error ? requestError.message : String(requestError), 'error')
    playing.value = false
    await nextTick()
    focus(document.querySelector('[data-library-play]') || document.querySelector('[data-library-close]'))
  }
}

async function finishPlayback(title: string, message: string) {
  destinationChoice.value = null
  playing.value = false
  showToast(title, message)
  await closeDetails()
}

async function cancelDestination() {
  destinationChoice.value = null
  await nextTick()
  focus(document.querySelector('[data-library-play]'))
}

function onKeyDown(event: KeyboardEvent) {
  if (destinationChoice.value) return
  const code = event.keyCode || event.which
  if (code === 461 || event.key === 'Escape') {
    event.preventDefault()
    if (selectedItem.value) closeDetails()
    else emit('navigate', 'radar')
    return
  }
  const direction = arrowDirections[code]
  if (!direction) return
  event.preventDefault()
  if (playing.value) return

  const current = document.activeElement
  if (selectedItem.value) {
    const close = document.querySelector('[data-library-close]')
    const play = document.querySelector('[data-library-play]')
    if ((direction === 'down' || direction === 'left') && current === close) focus(play)
    else if (direction === 'up' || direction === 'right') focus(close)
    return
  }

  const tab = document.querySelector('[data-view-nav="library"]')
  const refresh = document.querySelector('[data-refresh-button]')
  const cards = [...document.querySelectorAll('[data-library-card]')]
  if (current?.matches('[data-view-nav]')) {
    if (direction === 'left' || direction === 'right') moveViewTab(direction)
    else if (direction === 'down') focus(cards[0] || refresh)
    else focus(refresh)
    return
  }
  if (current === refresh) {
    if (direction === 'down') focus(cards[0])
    else if (direction === 'up' || direction === 'left') focus(tab)
    return
  }
  const grid = document.querySelector('.library-grid')
  const index = cards.findIndex((card) => card === current)
  if (index === -1 || !grid) return focus(tab)
  const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length
  if (direction === 'up') focus(cards[index - columns] || tab)
  if (direction === 'down') focus(cards[index + columns])
  if (direction === 'left' && index % columns > 0) focus(cards[index - 1])
  if (direction === 'right' && index % columns < columns - 1) focus(cards[index + 1])
}

function refreshWhenVisible() {
  if (!document.hidden && !selected.value) loadLibrary()
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  document.addEventListener('visibilitychange', refreshWhenVisible)
  refreshTimer = window.setInterval(refreshWhenVisible, 60_000)
  clockTimer = window.setInterval(() => { clock.value = new Date() }, 30_000)
  document.querySelector<HTMLElement>('[data-view-nav="library"]')?.focus({ preventScroll: true })
  loadLibrary()
})

onBeforeUnmount(() => {
  loadController?.abort()
  window.clearInterval(refreshTimer)
  window.clearInterval(clockTimer)
  window.clearTimeout(toastTimer)
  window.removeEventListener('keydown', onKeyDown)
  document.removeEventListener('visibilitychange', refreshWhenVisible)
})
</script>

<template>
  <main class="library-view">
    <header class="universe-topbar library-topbar">
      <div class="library-brand">
        <span class="library-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32"><path d="m12 9 11 7-11 7V9Z" /></svg>
        </span>
        <div><small>WATCH ON PLEX</small><strong>Reel Library</strong></div>
      </div>
      <ViewSwitcher active="library" @navigate="emit('navigate', $event)" />
      <div class="library-topbar-status">
        <span v-if="plexOnline !== null" class="library-connection" :class="{ online: plexOnline }">
          <i aria-hidden="true"></i>{{ plexOnline ? 'Plex online' : 'Plex offline' }}
        </span>
        <time>{{ timeFormat.format(clock) }}</time>
      </div>
    </header>

    <section class="library-content" aria-labelledby="library-heading">
      <div class="library-heading">
        <div>
          <h1 id="library-heading">Seeding now</h1>
          <p v-if="items.length">{{ items.length }} {{ items.length === 1 ? 'video' : 'videos' }} · Newest first</p>
        </div>
        <RefreshButton :busy="refreshing" @refresh="loadLibrary" />
      </div>

      <p v-if="error" class="library-state warning" role="alert">{{ error }}</p>
      <p v-else-if="loading" class="library-state" role="status">Loading seeding downloads…</p>
      <p v-else-if="!items.length" class="library-state">No completed videos are currently seeding.</p>
      <div v-if="items.length" class="library-grid">
        <button
          v-for="item in items"
          :key="item.id"
          :data-library-card="item.id"
          class="library-card reel-panel"
          type="button"
          @click="openDetails(item)"
        >
          <ReelVerifiedSeal v-if="item.verification?.state === 'verified'" />
          <span class="library-card-layout">
            <LibraryPoster :src="item.posterUrl" />
            <span class="library-card-copy">
              <span class="library-card-title">{{ item.title }}</span>
              <span v-if="item.verification?.summary" class="library-av">{{ item.verification.summary }}</span>
              <span class="library-card-meta">{{ fileDetails(item) }}</span>
              <span class="library-card-action" :class="{ ready: item.playStatus === 'ready' }">
                {{ item.playStatus === 'ready' ? 'Details ›' : playLabels[item.playStatus] }}
              </span>
            </span>
          </span>
        </button>
      </div>
    </section>

    <div v-if="selectedItem" v-show="!destinationChoice" class="library-backdrop" @click.self="closeDetails">
      <section class="library-dialog" role="dialog" aria-modal="true" aria-labelledby="library-title" :aria-busy="playing">
        <button class="library-close reel-control" data-library-close type="button" aria-label="Close video details" :disabled="playing" @click="closeDetails">×</button>
        <LibraryPoster :src="selectedItem.posterUrl" eager />
        <div class="library-dialog-copy">
          <h2 id="library-title">{{ selectedItem.title }}<span v-if="selectedItem.year"> ({{ selectedItem.year }})</span></h2>
          <p v-if="selectedItem.verification?.summary" class="library-av">{{ selectedItem.verification.summary }}</p>
          <p class="library-card-meta">
            {{ fileDetails(selectedItem) }}<template v-if="selectedItem.completedAt"> · Finished {{ dateFormat.format(selectedItem.completedAt * 1000) }}</template>
          </p>
          <p v-if="selectedItem.name !== selectedItem.title" class="library-filename">{{ selectedItem.name }}</p>
          <ul v-if="selectedItem.verification?.warnings?.length" class="library-warnings">
            <li v-for="warning in selectedItem.verification.warnings" :key="warning">{{ warning }}</li>
          </ul>
          <p v-if="selectedItem.playStatus !== 'ready'" class="library-card-action">{{ playLabels[selectedItem.playStatus] }}</p>
          <button
            v-else
            class="library-play reel-control"
            data-library-play
            type="button"
            :disabled="playing"
            @click="playSelected"
          >{{ playing ? 'Opening Plex…' : '▶ Play in Plex' }}</button>
        </div>
      </section>
    </div>

    <PlaybackDestinationPicker
      v-if="destinationChoice"
      :choice="destinationChoice"
      @cancel="cancelDestination"
      @browser="finishPlayback('Opened Plex Web', destinationChoice.title)"
      @tv="finishPlayback('Sent to Plex', $event)"
    />
    <ReelToast :toast="toast" />
  </main>
</template>

<style scoped src="../styles/library.css"></style>
