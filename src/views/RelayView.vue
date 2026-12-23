<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import ReelVerifiedSeal from '../components/ReelVerifiedSeal.vue'
import ViewSwitcher from '../components/ViewSwitcher.vue'
import { needsFastDownloadRefresh, normalizedDownloadPercent } from '../relay-downloads.js'

const emit = defineEmits(['navigate'])

const status = ref(null)
const torrents = ref([])
const downloads = ref([])
const loading = ref(true)
const refreshing = ref(false)
const promoting = ref(false)
const removing = ref(false)
const playingAkiraPoc = ref(false)
const error = ref('')
const confirmTorrent = ref(null)
const removeConfirmTorrent = ref(null)
const toast = ref(null)
const nowMs = ref(Date.now())
const torrentSnapshotAtMs = ref(Date.now())
const selections = reactive({})
let refreshTimer
let clockTimer
let toastTimer
let loadPromise
let viewMounted = false

const FAST_REFRESH_MS = 10_000
const IDLE_REFRESH_MS = 60_000

const fastDownloadRefresh = computed(() => needsFastDownloadRefresh(downloads.value))
const refreshIntervalSeconds = computed(() => (fastDownloadRefresh.value ? FAST_REFRESH_MS : IDLE_REFRESH_MS) / 1000)
const completedTorrents = computed(() => torrents.value.filter((torrent) => !torrent.removalClearance?.eligible))
const clearedTorrents = computed(() => torrents.value.filter((torrent) => torrent.removalClearance?.eligible))
const torrentSections = computed(() => [
  {
    id: 'completed',
    kicker: 'RELAY LIBRARY',
    title: 'Completed library',
    torrents: completedTorrents.value,
  },
  ...(clearedTorrents.value.length ? [{
    id: 'cleared',
    kicker: 'SAFE TO REMOVE',
    title: 'Reel Cleared',
    torrents: clearedTorrents.value,
  }] : []),
])

const summary = computed(() => ({
  completed: torrents.value.length,
  promoted: torrents.value.filter((torrent) => torrent.promotionState === 'promoted').length,
  readyFiles: torrents.value.reduce((count, torrent) => count + torrent.readyCount, 0),
  plexIndexedFiles: torrents.value.reduce((count, torrent) => count + torrent.plexIndexedCount, 0),
}))

function showToast(message, tone = 'success') {
  const titles = {
    success: 'Relay complete',
    warning: 'Needs attention',
    error: 'Relay action failed',
  }
  toast.value = { message, tone, title: titles[tone] || 'Reel Relay' }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = null }, 5000)
}

async function fetchJson(url, options) {
  const response = await fetch(url, options)
  const payload = await response.json().catch(() => ({}))
  if (!response.ok && response.status !== 207) throw new Error(payload.error || `Request failed (${response.status})`)
  return payload
}

async function playAkiraPoc() {
  if (playingAkiraPoc.value) return
  playingAkiraPoc.value = true
  try {
    await fetchJson('/api/relay/play-akira-poc', {
      method: 'POST',
      headers: { 'X-CSRF-Token': status.value?.csrfToken || '' },
    })
    showToast('Akira playback started in the native Plex app.')
  } catch (requestError) {
    showToast(requestError.message, 'error')
  } finally {
    playingAkiraPoc.value = false
  }
}

function syncSelections() {
  for (const torrent of torrents.value) {
    const readyIndexes = new Set(torrent.files.filter((file) => file.state === 'ready').map((file) => file.index))
    if (!selections[torrent.id]) {
      selections[torrent.id] = readyIndexes
      continue
    }
    selections[torrent.id] = new Set([...selections[torrent.id]].filter((index) => readyIndexes.has(index)))
  }
}

function scheduleNextRefresh() {
  clearTimeout(refreshTimer)
  if (!viewMounted) return
  const delay = fastDownloadRefresh.value ? FAST_REFRESH_MS : IDLE_REFRESH_MS
  refreshTimer = setTimeout(() => loadData({ quiet: true }), delay)
}

function loadData({ quiet = false } = {}) {
  if (loadPromise) return loadPromise

  const request = (async () => {
    if (quiet) refreshing.value = true
    else loading.value = true
    error.value = ''
    try {
      status.value = await fetchJson('/api/relay/status')
      if (!status.value.storage.mounted) throw new Error('The storage drive is not mounted. Run the media startup script first.')
      if (!status.value.transmission.online) throw new Error('Transmission is offline. Start the media stack and refresh.')
      const data = await fetchJson('/api/relay/torrents')
      torrents.value = data.torrents || []
      downloads.value = data.downloads || []
      torrentSnapshotAtMs.value = Date.parse(data.refreshedAt) || Date.now()
      nowMs.value = Date.now()
      syncSelections()
    } catch (requestError) {
      error.value = requestError.message
    } finally {
      loading.value = false
      refreshing.value = false
    }
  })()

  loadPromise = request
  return request.finally(() => {
    if (loadPromise === request) loadPromise = null
    scheduleNextRefresh()
  })
}

function toggleSelection(torrentId, fileIndex) {
  const current = new Set(selections[torrentId] || [])
  if (current.has(fileIndex)) current.delete(fileIndex)
  else current.add(fileIndex)
  selections[torrentId] = current
}

function selectedIndexes(torrentId) {
  return [...(selections[torrentId] || [])]
}

function openConfirmation(torrent) {
  if (!selectedIndexes(torrent.id).length) return
  confirmTorrent.value = torrent
  nextTick(() => focusElement(document.querySelector('[data-modal-action="cancel"]')))
}

function closeConfirmation() {
  confirmTorrent.value = null
  nextTick(() => focusElement(document.querySelector('[data-relay-action]:not(:disabled)')))
}

async function promoteTorrent() {
  const torrent = confirmTorrent.value
  if (!torrent) return
  promoting.value = true
  try {
    const result = await fetchJson('/api/relay/promote', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': status.value.csrfToken,
      },
      body: JSON.stringify({ torrentId: torrent.id, fileIndexes: selectedIndexes(torrent.id) }),
    })
    confirmTorrent.value = null
    if (result.failed) showToast(`${result.promoted} promoted, ${result.failed} need attention.`, 'warning')
    else showToast(result.promoted === 1 ? 'Movie linked to the movies folder.' : `${result.promoted} movies linked to the movies folder.`)
    await loadData({ quiet: true })
  } catch (requestError) {
    showToast(requestError.message, 'error')
  } finally {
    promoting.value = false
  }
}

function openRemoveConfirmation(torrent) {
  removeConfirmTorrent.value = torrent
  nextTick(() => focusElement(document.querySelector('[data-remove-modal-action="cancel"]')))
}

function closeRemoveConfirmation() {
  const torrentId = removeConfirmTorrent.value?.id
  removeConfirmTorrent.value = null
  nextTick(() => focusElement(document.querySelector(`[data-remove-torrent="${torrentId}"]`)))
}

function removalWarning(torrent) {
  if (!torrent || torrent.promotionState === 'promoted') return ''
  if (torrent.promotedCount > 0) {
    return `Only ${torrent.promotedCount} of ${torrent.files.length} eligible video files have been promoted. Any unpromoted download data will be permanently lost.`
  }
  return 'This download has not been promoted. Its movie data will be permanently lost.'
}

async function removeTorrentData() {
  const torrent = removeConfirmTorrent.value
  if (!torrent || removing.value) return
  removing.value = true

  try {
    await fetchJson('/api/relay/remove', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': status.value.csrfToken,
      },
      body: JSON.stringify({ torrentId: torrent.id }),
    })
    const preservedMovies = torrent.promotedCount > 0
    removeConfirmTorrent.value = null
    delete selections[torrent.id]
    await loadData({ quiet: true })
    showToast(
      preservedMovies
        ? 'Torrent and download data removed. Promoted movies remain in Plex.'
        : 'Torrent and download data removed.',
    )
  } catch (requestError) {
    showToast(requestError.message, 'error')
  } finally {
    removing.value = false
  }
}

function formatBytes(bytes = 0) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / (1024 ** unit)).toFixed(unit > 2 ? 2 : 0)} ${units[unit]}`
}

function formatDate(timestamp) {
  if (!timestamp) return 'Recently completed'
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(timestamp * 1000))
}

function formatClock(date) {
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

function liveSeedingSeconds(torrent) {
  const reported = Math.max(0, Number(torrent.secondsSeeding) || 0)
  if (torrent.status !== 6) return reported
  return reported + Math.max(0, Math.floor((nowMs.value - torrentSnapshotAtMs.value) / 1000))
}

function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  const days = Math.floor(hours / 24)
  return `${days}d ${hours % 24}h`
}

function formatRatio(ratio) {
  const value = Number(ratio)
  return Number.isFinite(value) && value >= 0 ? value.toFixed(2) : '—'
}

function downloadProgress(download) {
  return normalizedDownloadPercent(download.percentDone)
}

function formatProgress(download) {
  const value = Math.round(downloadProgress(download) * 10) / 10
  return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`
}

function liveDownloadEta(download) {
  if (!Number.isFinite(download.etaSeconds)) return null
  const elapsed = download.status === 4
    ? Math.max(0, Math.floor((nowMs.value - torrentSnapshotAtMs.value) / 1000))
    : 0
  return Math.max(0, download.etaSeconds - elapsed)
}

function downloadStatusLabel(download) {
  if (download.errorCode || download.error) return 'Needs attention'
  if (download.status === 0) return 'Paused'
  if (download.status === 1) return 'Verify queued'
  if (download.status === 2) return 'Checking'
  if (download.status === 3) return 'Queued'
  if (download.status === 4 && download.isStalled) return 'Waiting for peers'
  if (download.status === 4) return 'Downloading'
  return 'Preparing'
}

function downloadTone(download) {
  if (download.errorCode || download.error) return 'download-error'
  if (download.status === 0) return 'download-paused'
  if ([1, 2].includes(download.status)) return 'download-checking'
  if (download.status === 3) return 'download-queued'
  return 'download-active'
}

function downloadEtaLabel(download) {
  if (download.errorCode || download.error) return download.error || 'Transmission needs attention'
  if (download.status === 0) return 'Paused'
  if (download.status === 3) return 'Waiting in queue'
  if ([1, 2].includes(download.status)) return 'Checking local data'
  if (download.isStalled && !download.rateDownload) return 'Waiting for peers'
  const eta = liveDownloadEta(download)
  return eta === null ? 'Calculating ETA' : `${formatDuration(eta)} left`
}

function formatDownloadRate(rate) {
  return `${formatBytes(rate)}/s`
}

function relayStatusLabel(torrent) {
  if (torrent.promotionState === 'promoted') {
    return torrent.plexSyncState === 'indexed'
      ? 'Promoted & Plex Synced'
      : 'Promoted · Waiting for Plex Sync'
  }
  if (torrent.promotionState === 'partial') return 'Partially Promoted'
  if (torrent.promotionState === 'blocked' || torrent.conflictCount) return 'Not Promoted · Needs Attention'
  if (torrent.promotionState === 'empty') return 'Not Promoted · No Eligible Videos'
  return 'Not Promoted'
}

function relayStatusTone(torrent) {
  if (torrent.promotionState === 'promoted') return torrent.plexSyncState === 'indexed' ? 'synced' : 'waiting'
  if (torrent.promotionState === 'partial') return 'partial'
  if (torrent.promotionState === 'blocked' || torrent.conflictCount || torrent.promotionState === 'empty') return 'attention'
  return 'ready'
}

function promotedMediaSummary(torrent) {
  return [...new Set(torrent.files.map((file) => file.verification?.summary).filter(Boolean))].join('  •  ')
}

function fileStateLabel(file) {
  if (file.state === 'promoted') {
    if (file.plexState === 'indexed') return 'In Plex'
    if (file.plexState === 'pending') return 'Waiting for Plex'
    return 'Linked'
  }
  return {
    ready: 'Ready',
    conflict: 'Filename conflict',
    missing: 'Missing',
    invalid: 'Blocked',
  }[file.state] || file.state
}

function focusElement(element) {
  if (!element) return
  element.focus({ preventScroll: true })
  element.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' })
}

function visibleElements(selector) {
  return [...document.querySelectorAll(selector)].filter((element) => {
    if (element.disabled) return false
    const rect = element.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  })
}

function focusRelayLanding() {
  nextTick(() => {
    window.scrollTo(0, 0)
    document.querySelector('[data-view-nav="relay"]')?.focus({ preventScroll: true })
  })
}

function moveRelayFocus(direction) {
  const current = document.activeElement
  const radarNav = document.querySelector('[data-view-nav="radar"]')
  const relayNav = document.querySelector('[data-view-nav="relay"]')
  const refreshButton = document.querySelector('.refresh-button:not(:disabled)')
  const pocButton = document.querySelector('[data-play-akira-poc]:not(:disabled)')
  const cards = visibleElements('[data-download-card], [data-relay-card]')
  const actions = visibleElements('[data-relay-action]')
  const modalActions = visibleElements('[data-modal-action]')
  const modalClose = visibleElements('[data-modal-close]')[0]

  if (confirmTorrent.value || removeConfirmTorrent.value) {
    if (current === modalClose) {
      if (direction === 'down') focusElement(modalActions[0])
      return
    }
    const modalIndex = modalActions.indexOf(current)
    if (direction === 'up' && modalClose) focusElement(modalClose)
    if (direction === 'left') focusElement(modalActions[Math.max(0, modalIndex - 1)] || modalActions[0])
    if (direction === 'right') focusElement(modalActions[Math.min(modalActions.length - 1, modalIndex + 1)] || modalActions[0])
    return
  }

  if (!current || current === document.body) {
    focusElement(relayNav)
    return
  }

  if (current === radarNav || current === relayNav) {
    if (direction === 'left') focusElement(radarNav)
    if (direction === 'right') focusElement(relayNav)
    if (direction === 'up') focusElement(refreshButton)
    if (direction === 'down') focusElement(pocButton || cards[0] || actions[0] || refreshButton)
    return
  }

  if (current === refreshButton) {
    if (direction === 'up') focusElement(relayNav)
    if (direction === 'down') focusElement(pocButton || cards[0] || actions[0])
    return
  }

  if (current === pocButton) {
    if (direction === 'up') focusElement(relayNav)
    if (direction === 'down') focusElement(cards[0] || actions[0])
    if (direction === 'left') focusElement(radarNav)
    if (direction === 'right') focusElement(refreshButton || relayNav)
    return
  }

  const cardIndex = cards.indexOf(current)
  if (cardIndex !== -1) {
    if (direction === 'up') focusElement(cardIndex === 0 ? (pocButton || relayNav) : cards[cardIndex - 1])
    if (direction === 'down') focusElement(cards[Math.min(cards.length - 1, cardIndex + 1)])
    if (direction === 'left') focusElement(relayNav)
    if (direction === 'right') {
      const cardAction = [...current.querySelectorAll('[data-relay-action]')].find((element) => !element.disabled)
      focusElement(cardAction)
    }
    return
  }

  const actionIndex = actions.indexOf(current)
  if (actionIndex === -1) {
    focusElement(actions[0] || relayNav)
    return
  }

  if (direction === 'up') {
    const parentCard = current.closest('[data-relay-card]')
    focusElement(actionIndex === 0 ? (parentCard || relayNav) : actions[actionIndex - 1])
  }
  if (direction === 'down') {
    focusElement(actions[Math.min(actions.length - 1, actionIndex + 1)])
  }
  if (direction === 'left') focusElement(current.closest('[data-relay-card]') || relayNav)
}

function onKeyDown(event) {
  const code = event.keyCode || event.which
  const isBack = code === 461 || event.key === 'Escape'

  if (isBack) {
    event.preventDefault()
    if (removeConfirmTorrent.value) closeRemoveConfirmation()
    else if (confirmTorrent.value) closeConfirmation()
    else emit('navigate', 'radar')
    return
  }

  if (code === 13 && document.activeElement?.matches?.('[data-modal-close]')) {
    event.preventDefault()
    closeRemoveConfirmation()
    return
  }

  if (code === 13 && document.activeElement?.matches?.('[data-relay-card]')) {
    event.preventDefault()
    const cardAction = [...document.activeElement.querySelectorAll('[data-relay-action]')].find((element) => !element.disabled)
    focusElement(cardAction)
    return
  }

  const directions = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' }
  if (directions[code]) {
    event.preventDefault()
    moveRelayFocus(directions[code])
  }
}

onMounted(() => {
  viewMounted = true
  window.scrollTo(0, 0)
  window.addEventListener('keydown', onKeyDown)
  loadData().then(focusRelayLanding)
  clockTimer = setInterval(() => { nowMs.value = Date.now() }, 1000)
})

onBeforeUnmount(() => {
  viewMounted = false
  clearInterval(clockTimer)
  clearTimeout(refreshTimer)
  clearTimeout(toastTimer)
  window.removeEventListener('keydown', onKeyDown)
})
</script>

<template>
  <div class="relay-view app-shell">
    <div class="ambient ambient-one"></div>
    <div class="ambient ambient-two"></div>
    <div class="grid-glow"></div>

    <header class="topbar">
      <div class="brand" aria-label="Reel Relay">
        <span class="brand-mark relay-mark">
          <svg viewBox="0 0 32 32" aria-hidden="true"><path d="m12 9 11 7-11 7V9Z" /></svg>
        </span>
        <span>
          <small>Transmission → Movies</small>
          <strong>Reel Relay</strong>
        </span>
      </div>

      <ViewSwitcher active="relay" @navigate="emit('navigate', $event)" />

      <div class="relay-topbar-status">
        <div class="system-pills">
          <span class="system-pill" :class="{ online: status?.storage?.mounted }">
            <i></i> Storage
          </span>
          <span class="system-pill" :class="{ online: status?.transmission?.online }">
            <i></i> Transmission
          </span>
          <span class="system-pill" :class="{ online: status?.plex?.online }">
            <i></i> Plex
          </span>
        </div>
        <time>{{ formatClock(new Date(nowMs)) }}</time>
      </div>
    </header>

    <section class="plex-poc-strip" aria-label="Temporary Play in Plex proof of concept">
      <button
        class="plex-poc-button"
        data-play-akira-poc
        type="button"
        :disabled="playingAkiraPoc || !status"
        @click="playAkiraPoc"
      >
        <span aria-hidden="true">▶</span>
        {{ playingAkiraPoc ? 'Launching Plex…' : 'Play Akira (POC)' }}
      </button>
    </section>

    <main>
      <section class="relay-overview">
        <div>
          <p class="section-kicker">COMPLETED DOWNLOADS</p>
          <h1>Ready to relay</h1>
        </div>

        <button class="refresh-button" :class="{ spinning: refreshing }" :disabled="refreshing" @click="loadData({ quiet: true })">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.34 5.66M20 4v7h-7" /></svg>
          <span>{{ refreshing ? 'Syncing' : 'Refresh' }}</span>
        </button>
      </section>

      <section class="stat-grid" aria-label="Media summary">
        <article class="stat-card accent-cyan">
          <span class="stat-icon">↓</span>
          <div><strong>{{ summary.completed }}</strong><span>Completed downloads</span></div>
        </article>
        <article class="stat-card accent-violet">
          <span class="stat-icon">↗</span>
          <div><strong>{{ summary.readyFiles }}</strong><span>Files ready to relay</span></div>
        </article>
        <article class="stat-card accent-green">
          <span class="stat-icon">↗</span>
          <div><strong>{{ summary.promoted }}</strong><span>Fully linked</span></div>
        </article>
        <article class="stat-card accent-plex">
          <span class="stat-icon">✓</span>
          <div><strong>{{ summary.plexIndexedFiles }}</strong><span>Files indexed by Plex</span></div>
        </article>
      </section>

      <section v-if="!loading && !error && downloads.length" class="download-section" aria-labelledby="downloads-heading">
        <div class="download-heading">
          <div>
            <p class="section-kicker">TRANSMISSION ACTIVE</p>
            <h2 id="downloads-heading">In progress</h2>
          </div>
          <span class="download-cadence" :class="{ live: fastDownloadRefresh }">
            <i></i> AUTO · {{ refreshIntervalSeconds }} SEC
          </span>
        </div>

        <div class="download-list">
          <article
            v-for="download in downloads"
            :key="download.id"
            class="download-card"
            :class="downloadTone(download)"
            data-download-card
            tabindex="0"
          >
            <div class="download-icon" aria-hidden="true">
              <svg viewBox="0 0 32 32"><path d="M16 5v17m-7-7 7 7 7-7M7 27h18" /></svg>
            </div>

            <div class="download-copy">
              <div class="download-topline">
                <span class="download-state">{{ downloadStatusLabel(download) }}</span>
                <span>{{ download.peersConnected }} peer{{ download.peersConnected === 1 ? '' : 's' }}</span>
              </div>
              <h3>{{ download.name }}</h3>
              <p class="download-meta">
                <span>{{ formatBytes(download.downloadedSize) }} of {{ formatBytes(download.totalSize) }}</span>
                <b>•</b>
                <span>{{ formatDownloadRate(download.rateDownload) }}</span>
                <b>•</b>
                <span>{{ downloadEtaLabel(download) }}</span>
              </p>
              <div
                class="download-progress"
                role="progressbar"
                :aria-label="`${download.name} download progress`"
                aria-valuemin="0"
                aria-valuemax="100"
                :aria-valuenow="Math.round(downloadProgress(download))"
              >
                <span :style="{ width: `${downloadProgress(download)}%` }"></span>
              </div>
            </div>

            <div class="download-percent">
              <strong>{{ formatProgress(download) }}</strong>
              <span>{{ formatBytes(download.remainingSize) }} left</span>
            </div>
          </article>
        </div>
      </section>

      <div class="relay-library">
        <section v-if="loading || error" class="library-section" aria-labelledby="library-loading-heading">
          <div class="library-heading">
            <div>
              <p class="section-kicker">RELAY LIBRARY</p>
              <h2 id="library-loading-heading">Completed library</h2>
            </div>
          </div>

          <div v-if="error" class="notice error-notice">
            <span>!</span>
            <div><strong>Relay unavailable</strong><p>{{ error }}</p></div>
            <button data-relay-action @click="loadData()">Try again</button>
          </div>

          <div v-if="loading" class="skeleton-list" aria-label="Loading downloads">
            <div v-for="index in 3" :key="index" class="skeleton-card"><i></i><i></i><i></i></div>
          </div>
        </section>

        <template v-else>
          <section
            v-for="section in torrentSections"
            :key="section.id"
            class="library-section"
            :class="`library-section-${section.id}`"
            :aria-labelledby="`${section.id}-heading`"
          >
            <div class="library-heading">
              <div>
                <p class="section-kicker">{{ section.kicker }}</p>
                <h2 :id="`${section.id}-heading`">{{ section.title }}</h2>
              </div>
              <span class="library-count" :class="{ cleared: section.id === 'cleared' }">
                <i></i>
                {{ section.torrents.length }} torrent{{ section.torrents.length === 1 ? '' : 's' }}
              </span>
            </div>

            <div v-if="section.torrents.length" class="torrent-list">
          <article
            v-for="torrent in section.torrents"
            :key="torrent.id"
            class="torrent-card"
            :class="[`state-${torrent.promotionState}`, { 'compact-promoted': torrent.promotionState === 'promoted', 'reel-cleared': torrent.removalClearance?.eligible }]"
            data-relay-card
            tabindex="0"
          >
            <ReelVerifiedSeal v-if="torrent.verificationState === 'verified'" />

            <div class="torrent-header">
              <div class="torrent-title-wrap">
                <div class="torrent-badges">
                  <span class="state-badge" :class="relayStatusTone(torrent)">{{ relayStatusLabel(torrent) }}</span>
                  <span v-if="torrent.promotionState !== 'promoted'" class="file-count">{{ torrent.files.length }} video{{ torrent.files.length === 1 ? '' : 's' }}</span>
                  <span v-if="torrent.verificationState === 'review'" class="verification-badge review">REVIEW MEDIA <b>!</b></span>
                </div>
                <h3>{{ torrent.name }}</h3>
                <p class="torrent-meta">
                  <span>{{ formatBytes(torrent.totalSize) }}</span>
                  <b>•</b>
                  <span>Finished {{ formatDate(torrent.doneDate) }}</span>
                  <b>•</b>
                  <span class="seed-meta">
                  <span class="seed-indicator" :class="{ active: torrent.status === 6 }"></span>
                  {{ torrent.status === 6 ? 'Seeding' : 'Seeded' }} {{ formatDuration(liveSeedingSeconds(torrent)) }}
                  </span>
                  <b>•</b> Ratio {{ formatRatio(torrent.uploadRatio) }}
                  <b>•</b> {{ formatBytes(torrent.uploadedEver) }} uploaded
                </p>
              </div>
            </div>

            <div
              v-if="torrent.promotionState === 'promoted' && promotedMediaSummary(torrent)"
              class="promoted-media-details"
              :class="torrent.verificationState"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16v12H4zM8 3v3m8-3v3M8 18v3m8-3v3" /></svg>
              <span>{{ promotedMediaSummary(torrent) }}</span>
            </div>

            <div v-if="torrent.promotionState !== 'promoted' && torrent.files.length" class="file-list">
              <button
                v-for="file in torrent.files"
                :key="file.index"
                type="button"
                data-relay-action
                class="file-row"
                :class="[`file-${file.state}`, { selected: selections[torrent.id]?.has(file.index) }]"
                :disabled="file.state !== 'ready'"
                @click="toggleSelection(torrent.id, file.index)"
              >
                <span class="checkbox" aria-hidden="true">
                  <span v-if="file.state === 'promoted'">↗</span>
                  <svg v-else-if="selections[torrent.id]?.has(file.index)" viewBox="0 0 20 20"><path d="m4 10 4 4 8-9" /></svg>
                  <span v-else-if="file.state !== 'ready'">!</span>
                </span>
                <span class="file-copy">
                  <strong>{{ file.name }}</strong>
                  <small v-if="file.verification" class="verification-summary" :class="file.verification.state">{{ file.verification.summary }}</small>
                  <small v-else>{{ file.relativePath }}</small>
                </span>
                <span class="file-meta">
                  <strong>{{ formatBytes(file.size) }}</strong>
                  <small :class="file.plexState === 'indexed' ? 'plex-indexed' : (file.plexState === 'pending' ? 'plex-pending' : file.state)">{{ fileStateLabel(file) }}</small>
                </span>
              </button>
            </div>

            <div v-else-if="torrent.promotionState !== 'promoted'" class="no-video-note">No video files over 300 MB were found in this torrent.</div>

            <div class="torrent-footer" :class="{ compact: torrent.promotionState === 'promoted' }">
              <div v-if="torrent.promotionState !== 'promoted'" class="footer-message">
                <span class="pulse-disc"></span>
                <p><strong>{{ selectedIndexes(torrent.id).length }} selected</strong><small>Hard links use no extra disk space</small></p>
              </div>

              <div class="torrent-actions">
                <button
                  v-if="torrent.readyCount"
                  class="promote-button"
                  data-relay-action
                  :disabled="!selectedIndexes(torrent.id).length"
                  @click="openConfirmation(torrent)"
                >
                  Promote selected
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6" /></svg>
                </button>
                <button
                  class="remove-button"
                  :class="{ cleared: torrent.removalClearance?.eligible }"
                  data-relay-action
                  :data-remove-torrent="torrent.id"
                  type="button"
                  @click="openRemoveConfirmation(torrent)"
                >
                  Remove
                  <span aria-hidden="true">×</span>
                </button>
              </div>
            </div>
          </article>
        </div>

            <div v-else-if="section.id === 'completed'" class="empty-state">
              <div class="empty-orbit"><span>✓</span></div>
              <h3>{{ clearedTorrents.length ? 'Completed library is clear' : (downloads.length ? 'Nothing ready to relay yet' : 'Nothing waiting in the wings') }}</h3>
              <p>{{ clearedTorrents.length ? 'Seeded releases that are safe to remove are grouped below.' : (downloads.length ? 'Active downloads will move here automatically when complete.' : 'Completed downloads will appear here automatically.') }}</p>
            </div>
          </section>
        </template>
      </div>
    </main>

    <Transition name="modal">
      <div v-if="confirmTorrent" class="modal-backdrop" @click.self="closeConfirmation">
        <section class="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
          <div class="modal-icon">↗</div>
          <p class="section-kicker">Final check</p>
          <h2 id="confirm-title">Promote selected files?</h2>
          <p class="modal-description">This will hard-link <strong>{{ selectedIndexes(confirmTorrent.id).length }}</strong> selected video{{ selectedIndexes(confirmTorrent.id).length === 1 ? '' : 's' }} from:</p>
          <div class="modal-torrent">{{ confirmTorrent.name }}</div>
          <p class="modal-footnote">The torrent files stay exactly where they are, so Transmission can continue seeding.</p>
          <div class="modal-actions">
            <button class="secondary-button" data-modal-action="cancel" :disabled="promoting" @click="closeConfirmation">Cancel</button>
            <button class="promote-button" data-modal-action="confirm" :disabled="promoting" @click="promoteTorrent">
              {{ promoting ? 'Promoting…' : 'Yes, promote' }}
              <svg v-if="!promoting" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6" /></svg>
            </button>
          </div>
        </section>
      </div>
    </Transition>

    <Transition name="modal">
      <div v-if="removeConfirmTorrent" class="modal-backdrop" @click.self="closeRemoveConfirmation">
        <section class="confirm-modal remove-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="remove-confirm-title">
          <button class="modal-icon danger modal-close-button" data-modal-close type="button" aria-label="Close removal confirmation" @click="closeRemoveConfirmation">×</button>
          <p class="section-kicker danger-kicker">PERMANENT REMOVAL</p>
          <h2 id="remove-confirm-title">Remove torrent and data?</h2>
          <p class="modal-description">Transmission will stop tracking this torrent and permanently delete its downloaded data:</p>
          <div class="modal-torrent">{{ removeConfirmTorrent.name }}</div>
          <div v-if="removalWarning(removeConfirmTorrent)" class="modal-warning">
            <span>!</span>
            <p>{{ removalWarning(removeConfirmTorrent) }}</p>
          </div>
          <p class="modal-footnote"><strong>Promoted movie links under /storage/movies are preserved</strong> and remain available to Plex.</p>
          <div class="modal-actions">
            <button class="secondary-button" data-modal-action data-remove-modal-action="cancel" :disabled="removing" @click="closeRemoveConfirmation">Cancel</button>
            <button class="danger-button" data-modal-action data-remove-modal-action="confirm" :disabled="removing" @click="removeTorrentData">
              {{ removing ? 'Removing…' : 'Remove torrent + data' }}
            </button>
          </div>
        </section>
      </div>
    </Transition>

    <Transition name="relay-toast">
      <div
        v-if="toast"
        class="relay-toast"
        :class="toast.tone"
        :role="toast.tone === 'error' ? 'alert' : 'status'"
        :aria-live="toast.tone === 'error' ? 'assertive' : 'polite'"
        aria-atomic="true"
      >
        <span class="relay-toast-icon" aria-hidden="true">
          {{ toast.tone === 'success' ? '✓' : toast.tone === 'warning' ? '!' : '×' }}
        </span>
        <div>
          <strong>{{ toast.title }}</strong>
          <p>{{ toast.message }}</p>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped src="../styles/relay.css"></style>
