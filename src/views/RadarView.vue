<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import type { ApiError, RadarFeedResponse, RadarHandoffResponse, RadarLibraryMatchesResponse, RadarRelease } from '../../shared/api.ts'
import tmdbLogo from '../../assets/tmdb-logo.svg'
import MediaPoster from '../components/LibraryPoster.vue'
import PlaybackDestinationPicker from '../components/PlaybackDestinationPicker.vue'
import ReelAbout from '../components/ReelAbout.vue'
import ReelToast from '../components/ReelToast.vue'
import ReelVerifiedSeal from '../components/ReelVerifiedSeal.vue'
import RefreshButton from '../components/RefreshButton.vue'
import ViewSwitcher from '../components/ViewSwitcher.vue'
import { requestPlexPlayback } from '../plex-playback.ts'
import type { PlaybackDestination, Toast, ToastTone } from '../ui-types.ts'
import { arrowDirections, headerNavigationSelector, moveHeaderFocus } from '../view-navigation.ts'
import type { Direction, ViewName } from '../view-navigation.ts'

type LibraryMatch = RadarLibraryMatchesResponse['playbackMatches'][number]
type WarningMatch = Omit<LibraryMatch, 'id'> & { id?: string }

const emit = defineEmits<{ navigate: [view: ViewName] }>()

const AUTO_REFRESH_MS = 5 * 60 * 1000
const isTv = document.documentElement.classList.contains('tv-view')

const items = ref<RadarRelease[]>([])
const posterArtEnabled = ref(false)
const searchInput = ref('')
const activeQuery = ref('')
const selectedItem = ref<RadarRelease | null>(null)
const libraryMatches = ref<string[]>([])
const searchWarning = ref<RadarLibraryMatchesResponse | null>(null)
const searchCheckFailed = ref(false)
const loading = ref(true)
const refreshing = ref(false)
const error = ref('')
const fetchedAt = ref('')
const lastBuildDate = ref('')
const clock = ref(new Date())
const csrfToken = ref('')
const addingToTransmission = ref(false)
const playingMatchId = ref('')
const destinationChoice = ref<PlaybackDestination | null>(null)
const toast = ref<Toast | null>(null)

let destinationTrigger: HTMLElement | null = null
let requestController: AbortController | undefined
let refreshTimer: number | undefined
let clockTimer: number | undefined
let toastTimer: number | undefined
let radarActive = false

const isRecommended = computed(() => !activeQuery.value)
const heading = computed(() => (isRecommended.value ? 'Recommended for you' : `Results for “${activeQuery.value}”`))
const resultLabel = computed(() => `${items.value.length} ${items.value.length === 1 ? 'release' : 'releases'}`)
const warningMatches = computed<WarningMatch[]>(() => {
  const warning = searchWarning.value
  if (!warning) return []
  return warning.playbackMatches || warning.matches.map((filename) => ({ filename }))
})

function formatClock(date: Date) {
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

function relativeTime(value: string) {
  if (!value) return 'Not updated yet'
  const date = new Date(value)
  const seconds = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000))
  if (seconds < 45) return 'Updated just now'
  if (seconds < 3600) return `Updated ${Math.floor(seconds / 60)}m ago`
  return `Updated ${Math.floor(seconds / 3600)}h ago`
}

function scheduleRecommendedRefresh() {
  window.clearTimeout(refreshTimer)
  if (!radarActive || !isRecommended.value || document.hidden) return
  refreshTimer = window.setTimeout(async () => {
    await loadFeed({ silent: true })
    scheduleRecommendedRefresh()
  }, AUTO_REFRESH_MS)
}

async function loadFeed({ query = activeQuery.value, silent = false } = {}) {
  window.clearTimeout(refreshTimer)
  requestController?.abort()
  requestController = new AbortController()
  const { signal } = requestController

  refreshing.value = silent
  loading.value = !silent
  error.value = ''

  try {
    const params = new URLSearchParams()
    if (query) params.set('q', query)
    const suffix = query ? `?${params}` : ''
    const response = await fetch(`/api/feed${suffix}`, {
      headers: { Accept: 'application/json' },
      signal,
    })
    const payload: Partial<RadarFeedResponse & ApiError> = await response.json().catch(() => ({}))
    if (signal.aborted) return
    if (!response.ok) throw new Error(payload.error || 'Reel Radar could not load the feed.')

    items.value = payload.items || []
    posterArtEnabled.value = payload.posterArtEnabled === true
    fetchedAt.value = payload.fetchedAt || new Date().toISOString()
    lastBuildDate.value = payload.lastBuildDate || ''
    activeQuery.value = payload.query || ''
    csrfToken.value = payload.csrfToken || ''
  } catch (loadError) {
    if (!signal.aborted) {
      error.value = (loadError instanceof Error && loadError.message) || 'Reel Radar could not load the feed.'
    }
  } finally {
    if (!signal.aborted) {
      loading.value = false
      refreshing.value = false
      scheduleRecommendedRefresh()
    }
  }
}

async function checkMovieLibrary(query: string, signal: AbortSignal): Promise<RadarLibraryMatchesResponse | null> {
  try {
    const params = new URLSearchParams({ q: query })
    const response = await fetch(`/api/radar/library-matches?${params}`, { signal })
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}

async function submitSearch() {
  const query = searchInput.value.trim()
  if (!query) {
    await showRecommended()
    return
  }
  activeQuery.value = query
  selectedItem.value = null
  libraryMatches.value = []
  searchWarning.value = null
  searchCheckFailed.value = false
  const feed = loadFeed({ query })
  const signal = requestController?.signal
  if (!signal) return
  const [, library] = await Promise.all([feed, checkMovieLibrary(query, signal)])
  if (signal.aborted) return

  searchCheckFailed.value = !library
  if (library?.matches?.length) {
    searchWarning.value = library
    await nextTick()
    visibleElement('[data-search-warning-close]')?.focus({ preventScroll: true })
  } else {
    await focusFeedStart()
  }
}

async function showRecommended() {
  searchInput.value = ''
  activeQuery.value = ''
  selectedItem.value = null
  libraryMatches.value = []
  searchWarning.value = null
  searchCheckFailed.value = false
  await loadFeed({ query: '' })
  if (isRecommended.value) await focusFeedStart()
}

async function focusFeedStart() {
  await nextTick()
  if (!radarActive) return
  const firstTarget = visibleElement('.release-card:not(.skeleton-card)') || visibleElement('[data-nav="state-action"]')
  window.scrollTo(0, 0)
  firstTarget?.focus({ preventScroll: true })
}

async function focusLandingStart() {
  await nextTick()
  if (!radarActive) return
  const initialTarget = visibleElement('[data-search-warning-close]') ||
    visibleElement('[data-view-nav="radar"]') || visibleElement('[data-nav="search-button"]')
  initialTarget?.focus({ preventScroll: true })
  window.scrollTo(0, 0)
  window.requestAnimationFrame(() => {
    if (radarActive) window.scrollTo(0, 0)
  })
}

function retry() {
  loadFeed({ query: activeQuery.value })
}

function showToast(message: string, tone: ToastTone = 'success', duration = 7000, title?: string) {
  if (!radarActive) return
  const titles: Partial<Record<ToastTone, string>> = {
    pending: 'Sending to Transmission',
    success: 'Download started',
    duplicate: 'Already in Transmission',
    error: 'Transmission handoff failed',
  }
  window.clearTimeout(toastTimer)
  toast.value = { message, tone, title: title || titles[tone] || 'Transmission' }
  if (duration > 0) {
    toastTimer = window.setTimeout(() => { toast.value = null }, duration)
  }
}

function openDetails(item: RadarRelease) {
  libraryMatches.value = []
  selectedItem.value = item
  nextTick(() => visibleElement('.detail-close')?.focus())
}

function closeDetails() {
  libraryMatches.value = []
  selectedItem.value = null
  nextTick(() => visibleElement(`[data-item-id="${CSS.escape(selectedItemId.value || '')}"]`)?.focus())
}

async function closeModal() {
  if (!searchWarning.value) {
    closeDetails()
    return
  }
  searchWarning.value = null
  if (selectedItem.value) {
    await nextTick()
    const target = visibleElement('[data-library-cancel]') || visibleElement('.detail-close')
    target?.focus()
  } else {
    await focusFeedStart()
  }
}

async function playSearchMatch({ id, filename }: WarningMatch, target: EventTarget | null) {
  const warning = searchWarning.value
  if (!id || !warning || playingMatchId.value) return
  const button = target instanceof HTMLElement ? target : null
  playingMatchId.value = id
  window.clearTimeout(toastTimer)
  toast.value = null

  try {
    const result = await requestPlexPlayback(id, warning.csrfToken)
    if (result.status === 'choose-destination') {
      if (radarActive && searchWarning.value === warning) {
        destinationTrigger = button
        destinationChoice.value = { ...result, id, title: filename, csrfToken: warning.csrfToken }
      }
      return
    }
    if (searchWarning.value === warning) await closeModal()
    showToast(filename, 'success', 7000, 'Sent to Plex')
  } catch (playbackError) {
    showToast(playbackError instanceof Error ? playbackError.message : String(playbackError), 'error', 7000, 'Playback failed')
  } finally {
    playingMatchId.value = ''
    if (searchWarning.value === warning && !destinationChoice.value) {
      await nextTick()
      focusElement(button)
    }
  }
}

async function cancelDestination() {
  destinationChoice.value = null
  await nextTick()
  focusElement(destinationTrigger)
  destinationTrigger = null
}

async function finishDestination(title: string, message: string) {
  destinationChoice.value = null
  destinationTrigger = null
  await closeModal()
  showToast(message, 'success', 7000, title)
}

const selectedItemId = ref('')

function rememberAndOpen(item: RadarRelease) {
  selectedItemId.value = item.id
  openDetails(item)
}

async function addToTransmission(allowLibraryDuplicate = false) {
  if (!selectedItem.value || addingToTransmission.value) return
  const item = selectedItem.value
  addingToTransmission.value = true
  if (allowLibraryDuplicate) {
    closeDetails()
    showToast('Sending the selected release to Transmission…', 'pending', 0)
  }

  try {
    const response = await fetch('/api/radar/transmission', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken.value,
      },
      body: JSON.stringify({ itemId: item.id, allowLibraryDuplicate }),
    })
    const payload: Partial<RadarHandoffResponse> & Partial<ApiError> = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(payload.error || 'Transmission could not add this release.')

    if (payload.status === 'library-match') {
      if (selectedItem.value === item) {
        libraryMatches.value = payload.matches || []
        await nextTick()
        visibleElement('[data-library-cancel]')?.focus()
      }
      return
    }

    if (selectedItem.value === item) closeDetails()
    if (payload.status === 'duplicate') {
      showToast('This release is already in the Transmission queue.', 'duplicate')
    } else {
      showToast('The release was added and started downloading.', 'success')
    }
  } catch (handoffError) {
    showToast((handoffError instanceof Error && handoffError.message) || 'Transmission could not add this release.', 'error')
    if (selectedItem.value === item) nextTick(() => visibleElement('.transmission-button')?.focus())
  } finally {
    addingToTransmission.value = false
  }
}

function onVisibilityChange() {
  if (document.hidden) {
    window.clearTimeout(refreshTimer)
    return
  }
  if (!radarActive || loading.value || refreshing.value) return
  if (isRecommended.value && fetchedAt.value) {
    const age = Date.now() - new Date(fetchedAt.value).getTime()
    if (age >= AUTO_REFRESH_MS) {
      loadFeed({ silent: true })
      return
    }
  }
  scheduleRecommendedRefresh()
}

function focusElement(element: HTMLElement | null | undefined) {
  if (!radarActive || !element?.isConnected) return
  element.focus({ preventScroll: true })
  element.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' })
}

function visibleElement(selector: string) {
  if (!radarActive) return null
  const element = document.querySelector<HTMLElement>(selector)
  if (!element) return null
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 ? element : null
}

function cardColumns() {
  const grid = visibleElement('.release-grid')
  if (!grid) return 1
  return Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length)
}

function moveSearchWarningFocus(step: number) {
  const actions = [...document.querySelectorAll<HTMLElement>('[data-search-warning-action]:not(:disabled)')]
  if (!actions.length) return
  const current = actions.findIndex((action) => action === document.activeElement)
  const next = current === -1
    ? (step > 0 ? 0 : actions.length - 1)
    : (current + step + actions.length) % actions.length
  focusElement(actions[next])
}

function moveFocus(direction: Direction) {
  if (searchWarning.value) {
    if (direction === 'up' || direction === 'down') moveSearchWarningFocus(direction === 'down' ? 1 : -1)
    return
  }

  if (selectedItem.value) {
    const current = document.activeElement
    if (libraryMatches.value.length) {
      const cancel = visibleElement('[data-library-cancel]')
      const confirm = visibleElement('[data-library-confirm]:not(:disabled)')
      if (direction === 'left' || direction === 'up') focusElement(cancel)
      else if (current === cancel) focusElement(confirm)
      else if (current !== confirm) focusElement(cancel)
      return
    }

    const closeButton = visibleElement('.detail-close')
    const handoffButton = visibleElement('.transmission-button:not(:disabled)')
    if (current === closeButton && (direction === 'down' || direction === 'left')) focusElement(handoffButton)
    else if (current === handoffButton && (direction === 'up' || direction === 'right')) focusElement(closeButton)
    else focusElement(closeButton || handoffButton)
    return
  }

  const current = document.activeElement
  const searchInputElement = visibleElement('.search-input')
  const searchButtonElement = visibleElement('.search-button')
  const radarNav = visibleElement('[data-view-nav="radar"]')
  const refreshButton = visibleElement('[data-refresh-button]')
  const stateAction = visibleElement('[data-nav="state-action"]')
  const cards = [...document.querySelectorAll<HTMLElement>('.release-card:not(.skeleton-card)')]

  if (!current || current === document.body) {
    focusElement(searchButtonElement || radarNav || stateAction || cards[0])
    return
  }

  if (current.matches(headerNavigationSelector)) {
    if (direction === 'left' || direction === 'right') moveHeaderFocus(direction)
    if (direction === 'down') focusElement(searchButtonElement || stateAction || cards[0])
    return
  }

  if (current === searchInputElement) {
    if (direction === 'up') focusElement(radarNav)
    if (direction === 'right') focusElement(searchButtonElement)
    if (direction === 'down') focusElement(stateAction || cards[0] || refreshButton)
    return
  }

  if (current === searchButtonElement) {
    if (direction === 'up') focusElement(radarNav)
    if (direction === 'left') focusElement(searchInputElement)
    if (direction === 'right') focusElement(refreshButton)
    if (direction === 'down') focusElement(stateAction || cards[0] || refreshButton)
    return
  }

  if (current === refreshButton) {
    if (direction === 'up' || direction === 'left') focusElement(searchButtonElement || searchInputElement)
    if (direction === 'down') focusElement(cards[Math.min(cardColumns() - 1, cards.length - 1)] || stateAction)
    return
  }

  if (current === stateAction) {
    if (direction === 'up') focusElement(searchInputElement)
    return
  }

  const cardIndex = cards.findIndex((card) => card === current)
  if (cardIndex === -1) {
    focusElement(searchButtonElement || radarNav || stateAction || cards[0])
    return
  }

  const columns = cardColumns()
  let nextIndex = cardIndex
  if (direction === 'left' && cardIndex % columns > 0) nextIndex = cardIndex - 1
  if (direction === 'right' && cardIndex % columns < columns - 1 && cardIndex + 1 < cards.length) nextIndex = cardIndex + 1
  if (direction === 'up') nextIndex = cardIndex - columns
  if (direction === 'down' && cardIndex + columns < cards.length) nextIndex = cardIndex + columns

  if (nextIndex < 0) focusElement(searchButtonElement || radarNav)
  else focusElement(cards[nextIndex])
}

function onKeyDown(event: KeyboardEvent) {
  if (destinationChoice.value) return
  const code = event.keyCode || event.which

  if (searchWarning.value && event.key === 'Tab') {
    event.preventDefault()
    moveSearchWarningFocus(event.shiftKey ? -1 : 1)
    return
  }

  const isWebOsBack = code === 461
  if (isWebOsBack || event.key === 'Escape') {
    if (searchWarning.value || selectedItem.value) {
      event.preventDefault()
      closeModal()
    } else if (!isRecommended.value) {
      event.preventDefault()
      showRecommended()
    } else if (isWebOsBack) {
      event.preventDefault()
      if (window.webOS?.platformBack) window.webOS.platformBack()
      else window.close()
    }
    return
  }

  const direction = arrowDirections[code]
  if (direction) {
    event.preventDefault()
    moveFocus(direction)
  }
}

onMounted(() => {
  if ('scrollRestoration' in window.history) {
    window.history.scrollRestoration = 'manual'
  }
  window.scrollTo(0, 0)
})

onActivated(() => {
  radarActive = true
  window.addEventListener('keydown', onKeyDown)
  document.addEventListener('visibilitychange', onVisibilityChange)
  clock.value = new Date()
  clockTimer = window.setInterval(() => {
    clock.value = new Date()
  }, 30_000)
  if (!requestController) {
    void loadFeed().then(() => {
      if (isRecommended.value) void focusLandingStart()
    })
    return
  }
  void focusLandingStart()
  onVisibilityChange()
})

function pauseRadar() {
  radarActive = false
  window.clearTimeout(refreshTimer)
  window.clearTimeout(toastTimer)
  window.clearInterval(clockTimer)
  window.removeEventListener('keydown', onKeyDown)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  selectedItem.value = null
  libraryMatches.value = []
  destinationChoice.value = null
  destinationTrigger = null
  toast.value = null
}

// Give in-flight searches a chance to finish while Radar is hidden.
onDeactivated(pauseRadar)
onBeforeUnmount(() => {
  pauseRadar()
  requestController?.abort()
})
</script>

<template>
  <main class="radar-view app-shell">
    <div class="ambient ambient-one"></div>
    <div class="ambient ambient-two"></div>

    <header class="topbar universe-topbar">
      <div class="brand-lockup">
        <div class="radar-mark" aria-hidden="true">
          <span class="radar-sweep"></span>
          <span class="radar-dot"></span>
        </div>
        <div>
          <small class="eyebrow">YOUR MEDIA SCOUT</small>
          <strong class="brand">Reel Radar</strong>
        </div>
      </div>

      <ViewSwitcher active="radar" @navigate="emit('navigate', $event)" />

      <div class="topbar-status">
        <time>{{ formatClock(clock) }}</time>
        <ReelAbout />
      </div>
    </header>

    <section class="search-hero" aria-label="Torrent search">
      <div class="hero-copy">
        <p class="section-kicker">FIND WHAT’S NEXT</p>
        <h2>What are we watching?</h2>
      </div>

      <form class="search-form" @submit.prevent="submitSearch">
        <div class="search-field-wrap">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7"></circle>
            <path d="m16.5 16.5 4 4"></path>
          </svg>
          <input
            v-model="searchInput"
            class="search-input"
            data-focusable
            data-nav="search-input"
            type="search"
            inputmode="search"
            autocomplete="off"
            placeholder="Search movies and series"
            aria-label="Search movies and series"
          />
          <button
            v-if="searchInput"
            class="clear-button reel-control"
            type="button"
            aria-label="Clear search"
            @click="showRecommended"
          >
            ×
          </button>
        </div>
        <button class="search-button reel-control" data-focusable data-nav="search-button" type="submit">
          Search
          <span aria-hidden="true">↗</span>
        </button>
      </form>
    </section>

    <section class="feed-section" aria-live="polite">
      <div class="feed-heading">
        <div>
          <div class="feed-title-row">
            <h2>{{ heading }}</h2>
            <span v-if="!loading && !error" class="result-count">{{ resultLabel }}</span>
          </div>
          <p v-if="isRecommended" class="feed-caption">
            Hand-picked releases from your Recommended feed
          </p>
          <p v-else class="feed-caption">
            Ranked by title, year, and A/V fit
          </p>
          <p v-if="searchCheckFailed" class="feed-caption search-check-status" role="status">The movie library could not be checked.</p>
          <div v-if="!isRecommended && posterArtEnabled" class="poster-credits" aria-label="Artwork credits">
            <img :src="tmdbLogo" alt="The Movie Database" />
            <span>This product uses the TMDB API but is not endorsed or certified by TMDB.</span>
          </div>
        </div>

        <div class="refresh-status">
          <span v-if="isRecommended" class="auto-refresh"><i></i> AUTO-REFRESH · 5 MIN</span>
          <span>{{ relativeTime(fetchedAt) }}</span>
          <RefreshButton :busy="loading || refreshing" @refresh="loadFeed({ silent: true })" />
        </div>
      </div>

      <div v-if="loading" class="release-grid" :class="{ 'poster-grid': !isRecommended }" aria-label="Loading releases">
        <article v-for="index in 10" :key="index" class="release-card skeleton-card">
          <div class="skeleton skeleton-tag"></div>
          <div class="skeleton skeleton-title"></div>
          <div class="skeleton skeleton-title short"></div>
          <div class="skeleton skeleton-meta"></div>
        </article>
      </div>

      <div v-else-if="error" class="state-panel error-panel">
        <div class="state-icon">!</div>
        <div>
          <p class="section-kicker">SIGNAL LOST</p>
          <h3>We couldn’t reach the feed</h3>
          <p>{{ error }}</p>
        </div>
        <button class="primary-button reel-control" data-focusable data-nav="state-action" type="button" @click="retry">Try again</button>
      </div>

      <div v-else-if="!items.length" class="state-panel">
        <div class="state-icon">⌁</div>
        <div>
          <p class="section-kicker">NO MATCHES</p>
          <h3>Nothing showed up on the radar</h3>
          <p>Try a shorter title or a different spelling.</p>
        </div>
        <button class="primary-button reel-control" data-focusable data-nav="state-action" type="button" @click="showRecommended">Back to Recommended</button>
      </div>

      <div v-else class="release-grid" :class="{ 'poster-grid': !isRecommended }">
        <button
          v-for="(item, index) in items"
          :key="item.id"
          :data-item-id="item.id"
          :data-card-index="index"
          class="release-card reel-panel"
          :class="item.avFit ? ['reel-certified', `certified-rank-${item.avFit.rank}`] : []"
          data-focusable
          type="button"
          @click="rememberAndOpen(item)"
        >
          <div class="card-glow"></div>
          <div class="release-layout">
            <MediaPoster v-if="!isRecommended" class="radar-card-poster" :src="item.posterUrl" viewport />
            <div class="release-details">
              <div class="card-topline">
                <span class="category-pill">{{ item.category }}</span>
                <span v-if="item.avFit" class="certified-badge">
                  REEL CERTIFIED <b>#{{ item.avFit.rank }}</b>
                </span>
              </div>
              <div class="card-copy">
                <h3>{{ item.title }}</h3>
                <p v-if="item.avFit?.signals.length" class="fit-summary">{{ item.avFit.signals.slice(0, 3).join(' · ') }}</p>
              </div>
              <div class="card-meta">
                <span>{{ item.size }}</span>
                <span class="seed-count"><i></i>{{ item.seeders }} seeds</span>
              </div>
              <div class="card-footer">
                <span>{{ item.publishedLabel }}</span>
                <span class="details-cue">DETAILS <b>›</b></span>
              </div>
            </div>
          </div>
        </button>
      </div>
    </section>

    <div v-if="searchWarning || selectedItem" v-show="!destinationChoice" class="modal-backdrop" role="presentation" @click.self="closeModal">
      <section
        class="detail-modal"
        :class="selectedItem?.avFit ? `certified-rank-${selectedItem.avFit.rank}` : null"
        role="dialog"
        aria-modal="true"
        aria-labelledby="detail-title"
      >
        <ReelVerifiedSeal v-if="selectedItem?.avFit && !libraryMatches.length && !warningMatches.length" class="certified-watermark" certified />
        <div v-if="libraryMatches.length || warningMatches.length" class="detail-content library-warning" :class="{ 'search-warning': searchWarning }">
          <h2 id="detail-title">Possible duplicate</h2>
          <p v-if="searchWarning">Files in your movie library match “{{ activeQuery }}”.</p>
          <p v-else>These titles in your movie library look similar to this release.</p>
          <ul v-if="searchWarning" class="search-match-list" data-search-warning-list>
            <li v-for="match in warningMatches" :key="match.id || match.filename" class="search-match-row">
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
                @click="playSearchMatch(match, $event.currentTarget)"
              >{{ playingMatchId === match.id ? 'Opening Plex…' : '▶ Play in Plex' }}</button>
            </li>
          </ul>
          <ul v-else>
            <li v-for="filename in libraryMatches" :key="filename">{{ filename }}</li>
          </ul>
          <div v-if="searchWarning" class="library-warning-actions">
            <button class="transmission-button reel-control" data-search-warning-close data-search-warning-action type="button" @click="closeModal">Continue to results</button>
          </div>
          <div v-else class="library-warning-actions">
            <button class="transmission-button library-cancel reel-control" data-library-cancel type="button" @click="closeDetails">Cancel</button>
            <button class="transmission-button reel-control" data-library-confirm type="button" :disabled="addingToTransmission" @click="addToTransmission(true)">Add anyway</button>
          </div>
        </div>
        <div v-else-if="selectedItem" class="detail-content">
          <div class="detail-topline">
            <div class="detail-tags">
              <span class="category-pill">{{ selectedItem.category }}</span>
              <span v-if="selectedItem.avFit" class="certified-badge">
                REEL CERTIFIED <b>#{{ selectedItem.avFit.rank }}</b>
              </span>
            </div>
            <button class="detail-close reel-control" data-focusable type="button" aria-label="Close details" @click="closeDetails">×</button>
          </div>
          <p class="section-kicker">RELEASE DETAILS</p>
          <h2 id="detail-title">{{ selectedItem.title }}</h2>
          <div class="detail-stats">
            <div><span>SIZE</span><strong>{{ selectedItem.size }}</strong></div>
            <div><span>SEEDERS</span><strong class="positive">{{ selectedItem.seeders }}</strong></div>
            <div><span>LEECHERS</span><strong>{{ selectedItem.leechers }}</strong></div>
            <div><span>ADDED</span><strong>{{ selectedItem.publishedLabel }}</strong></div>
          </div>
          <a
            v-if="!isTv && selectedItem.iptorrentsUrl"
            class="iptorrents-link"
            :href="selectedItem.iptorrentsUrl"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="View on IPTorrents (opens in a new tab)"
          >
            View on IPTorrents <span aria-hidden="true">↗</span>
          </a>
          <div class="transmission-handoff">
            <div class="handoff-copy">
              <span class="handoff-icon" aria-hidden="true">↓</span>
              <div>
                <strong>Ready to download</strong>
                <p>Add this release to Transmission.</p>
              </div>
            </div>
            <button
              class="transmission-button reel-control"
              data-focusable
              type="button"
              :disabled="addingToTransmission"
              @click="addToTransmission()"
            >
              {{ addingToTransmission ? 'Checking library…' : 'Add to Transmission' }}
              <span aria-hidden="true">↗</span>
            </button>
          </div>
        </div>
      </section>
    </div>

    <PlaybackDestinationPicker
      v-if="destinationChoice"
      :choice="destinationChoice"
      @cancel="cancelDestination"
      @browser="finishDestination('Opened Plex Web', destinationChoice.title)"
      @tv="finishDestination('Sent to Plex', $event)"
    />
    <ReelToast :toast="toast" />
  </main>
</template>

<style scoped src="../styles/radar.css"></style>
