<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type {
  ApiError,
  RelayDownload,
  RelayDownloadAction,
  RelayDownloadsResponse,
  RelayFile,
  RelayPromotionResponse,
  RelayRemovalResponse,
  RelayStatusResponse,
  RelayTorrent,
  RelayTorrentsResponse,
} from '../../shared/api.ts'
import ReelAbout from '../components/ReelAbout.vue'
import ReelToast from '../components/ReelToast.vue'
import RefreshButton from '../components/RefreshButton.vue'
import ViewSwitcher from '../components/ViewSwitcher.vue'
import { formatBytes, formatDuration } from '../display-formats.ts'
import { needsFastDownloadRefresh, normalizedDownloadPercent } from '../relay-downloads.ts'
import type { Toast } from '../ui-types.ts'
import { arrowDirections, headerNavigationSelector, moveHeaderFocus } from '../view-navigation.ts'
import type { Direction, ViewName } from '../view-navigation.ts'

const emit = defineEmits<{ navigate: [view: ViewName] }>()

const status = ref<RelayStatusResponse | null>(null)
const torrents = ref<RelayTorrent[]>([])
const downloads = ref<RelayDownload[]>([])
const loadingCompleted = ref(true)
const refreshingDownloads = ref(false)
const promoting = ref(false)
const removing = ref(false)
const completedError = ref('')
const downloadError = ref('')
const confirmTorrent = ref<RelayTorrent | null>(null)
const removeConfirmTorrent = ref<RelayTorrent | null>(null)
const cancelDownload = ref<RelayDownload | null>(null)
const deletePartialFiles = ref(true)
const pendingDownloadAction = ref<RelayDownloadAction | null>(null)
const toast = ref<Toast | null>(null)
const nowMs = ref(Date.now())
const torrentSnapshotAtMs = ref(Date.now())
const downloadSnapshotAtMs = ref(Date.now())
const selections = reactive<Partial<Record<number, Set<number>>>>({})
const refreshController = new AbortController()
const { signal } = refreshController
let completedRefreshTimer: number | undefined
let downloadRefreshTimer: number | undefined
let clockTimer: number | undefined
let toastTimer: number | undefined
let completedRequest: Promise<void> | null = null
let downloadsRequest: Promise<void> | null = null

const FAST_REFRESH_MS = 10_000
const IDLE_REFRESH_MS = 60_000
const CARD_ACTION_SELECTOR = '[data-relay-action]:not(:disabled), [data-download-action]:not(:disabled)'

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

const toastTitles = {
  success: 'Relay complete',
  warning: 'Needs attention',
  error: 'Relay action failed',
}

function showToast(message: string, tone: keyof typeof toastTitles = 'success', title = toastTitles[tone]) {
  toast.value = { message, tone, title }
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => { toast.value = null }, 5000)
}

async function fetchJson<T>(url: string, options: RequestInit): Promise<T> {
  const response = await fetch(url, options)
  const payload: unknown = await response.json().catch(() => ({}))
  if (!response.ok && response.status !== 207) {
    const { error } = (payload ?? {}) as Partial<ApiError>
    throw new Error(error || `Request failed (${response.status})`)
  }
  return payload as T
}

function syncSelections() {
  for (const torrent of torrents.value) {
    if (torrent.id === undefined) continue
    const readyIndexes = new Set(torrent.files.filter((file) => file.state === 'ready').map((file) => file.index))
    const current = selections[torrent.id]
    selections[torrent.id] = current ? new Set([...current].filter((index) => readyIndexes.has(index))) : readyIndexes
  }
}

function loadCompleted() {
  if (completedRequest || signal.aborted) return completedRequest
  window.clearTimeout(completedRefreshTimer)
  completedRequest = (async () => {
    try {
      status.value = await fetchJson<RelayStatusResponse>('/api/relay/status', { signal })
      if (!status.value.storage.mounted) throw new Error('Mount the configured storage drive and refresh.')
      if (!status.value.transmission.online) throw new Error('Start Transmission and refresh.')
      const data = await fetchJson<RelayTorrentsResponse>('/api/relay/torrents', { signal })
      torrents.value = data.torrents || []
      torrentSnapshotAtMs.value = Date.parse(data.refreshedAt) || Date.now()
      nowMs.value = Date.now()
      syncSelections()
      completedError.value = ''
    } catch (requestError) {
      if (!signal.aborted) completedError.value = requestError instanceof Error ? requestError.message : String(requestError)
    } finally {
      loadingCompleted.value = false
    }
  })().finally(() => {
    completedRequest = null
    if (!signal.aborted) completedRefreshTimer = window.setTimeout(loadCompleted, IDLE_REFRESH_MS)
  })
  return completedRequest
}

async function refreshCompletedAfterCurrent() {
  // An in-flight request may have read Transmission before the latest change.
  if (completedRequest) await completedRequest
  return loadCompleted()
}

function loadDownloads() {
  if (downloadsRequest || signal.aborted) return downloadsRequest
  window.clearTimeout(downloadRefreshTimer)
  refreshingDownloads.value = true
  downloadsRequest = (async () => {
    try {
      const data = await fetchJson<RelayDownloadsResponse>('/api/relay/downloads', { signal })
      const nextDownloads = data.downloads
      const nextIds = new Set(nextDownloads.map(({ hashString, id }) => hashString ?? id))
      const downloadLeftQueue = downloads.value.some(({ hashString, id }) => !nextIds.has(hashString ?? id))
      downloads.value = nextDownloads
      downloadSnapshotAtMs.value = Date.parse(data.refreshedAt) || Date.now()
      nowMs.value = Date.now()
      downloadError.value = ''
      if (downloadLeftQueue) void refreshCompletedAfterCurrent()
    } catch (requestError) {
      if (!signal.aborted) downloadError.value = requestError instanceof Error ? requestError.message : String(requestError)
    }
  })().finally(() => {
    downloadsRequest = null
    refreshingDownloads.value = false
    if (!signal.aborted) {
      const delay = fastDownloadRefresh.value ? FAST_REFRESH_MS : IDLE_REFRESH_MS
      downloadRefreshTimer = window.setTimeout(loadDownloads, delay)
    }
  })
  return downloadsRequest
}

function refreshRelay() {
  void loadDownloads()
  void loadCompleted()
}

function openDownloadCancellation(download: RelayDownload) {
  if (!download.hashString || pendingDownloadAction.value) return
  deletePartialFiles.value = true
  cancelDownload.value = download
  void nextTick(() => focusElement(document.querySelector<HTMLElement>('[data-cancel-download-keep]')))
}

function closeDownloadCancellation() {
  if (pendingDownloadAction.value) return
  const hash = cancelDownload.value?.hashString
  cancelDownload.value = null
  if (hash) void nextTick(() => focusDownloadControls(hash, 'cancel'))
}

function toggleDownload(download: RelayDownload) {
  if (!download.hashString) return
  void changeDownload({ hashString: download.hashString, action: download.status === 0 ? 'resume' : 'pause' })
}

function confirmDownloadCancellation() {
  const hashString = cancelDownload.value?.hashString
  if (hashString) void changeDownload({ hashString, action: 'cancel', deletePartialFiles: deletePartialFiles.value })
}

function focusDownloadControls(hash: string, control: 'toggle' | 'cancel') {
  const card = document.querySelector<HTMLElement>(`[data-download-hash="${CSS.escape(hash)}"]`)
  const button = card?.querySelector<HTMLElement>(`[data-download-action="${control}"]:not(:disabled)`)
  focusElement(button || card || visibleElements('[data-download-card], [data-relay-card]')[0] ||
    document.querySelector<HTMLElement>('[data-view-nav="relay"]'))
}

async function changeDownload(command: RelayDownloadAction) {
  const csrfToken = status.value?.csrfToken
  if (pendingDownloadAction.value || !csrfToken) return
  const { hashString, action } = command
  const startingFocus = document.activeElement
  pendingDownloadAction.value = command
  try {
    await fetchJson('/api/relay/downloads/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify(command),
    })
    if (signal.aborted) return
    const message = command.action === 'cancel'
      ? (command.deletePartialFiles ? 'Download canceled and partial files deleted.' : 'Download canceled. Partial files kept.')
      : action === 'pause' ? 'Download paused.' : 'Download resumed.'
    showToast(message, 'success', 'Transmission updated')
  } catch (requestError) {
    if (!signal.aborted) showToast(requestError instanceof Error ? requestError.message : String(requestError), 'error')
  } finally {
    if (!signal.aborted) {
      // Any poll that started before the action may still contain the previous state.
      if (downloadsRequest) await downloadsRequest
      await loadDownloads()
      if (!signal.aborted) {
        if (action === 'cancel') cancelDownload.value = null
        pendingDownloadAction.value = null
        await nextTick()
        if (document.activeElement === document.body || document.activeElement === startingFocus) {
          focusDownloadControls(hashString, action === 'cancel' ? 'cancel' : 'toggle')
        }
      }
    }
  }
}

function toggleSelection(torrentId: number | undefined, fileIndex: number) {
  if (torrentId === undefined) return
  const current = new Set(selections[torrentId] || [])
  if (current.has(fileIndex)) current.delete(fileIndex)
  else current.add(fileIndex)
  selections[torrentId] = current
}

function isFileSelected(torrentId: number | undefined, fileIndex: number) {
  return torrentId !== undefined && (selections[torrentId]?.has(fileIndex) ?? false)
}

function selectedIndexes(torrentId: number | undefined) {
  return torrentId === undefined ? [] : [...(selections[torrentId] || [])]
}

function openConfirmation(torrent: RelayTorrent) {
  if (!selectedIndexes(torrent.id).length) return
  confirmTorrent.value = torrent
  nextTick(() => focusElement(document.querySelector<HTMLElement>('[data-modal-action="cancel"]')))
}

function closeConfirmation() {
  confirmTorrent.value = null
  nextTick(() => focusElement(document.querySelector<HTMLElement>('[data-relay-action]:not(:disabled)')))
}

async function promoteTorrent() {
  const torrent = confirmTorrent.value
  const csrfToken = status.value?.csrfToken
  if (torrent?.id === undefined || !csrfToken) return
  promoting.value = true
  try {
    const result = await fetchJson<RelayPromotionResponse>('/api/relay/promote', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ torrentId: torrent.id, fileIndexes: selectedIndexes(torrent.id) }),
    })
    confirmTorrent.value = null
    if (result.failed) showToast(`${result.promoted} promoted, ${result.failed} need attention.`, 'warning')
    else showToast(result.promoted === 1 ? 'Movie linked to the movies folder.' : `${result.promoted} movies linked to the movies folder.`)
    await refreshCompletedAfterCurrent()
  } catch (requestError) {
    showToast(requestError instanceof Error ? requestError.message : String(requestError), 'error')
  } finally {
    promoting.value = false
  }
}

function openRemoveConfirmation(torrent: RelayTorrent) {
  if (!torrent.hashString) return
  removeConfirmTorrent.value = torrent
  nextTick(() => focusElement(document.querySelector<HTMLElement>('[data-remove-modal-action="cancel"]')))
}

function closeRemoveConfirmation() {
  const hash = removeConfirmTorrent.value?.hashString
  removeConfirmTorrent.value = null
  if (hash) nextTick(() => focusElement(document.querySelector<HTMLElement>(`[data-remove-torrent="${CSS.escape(hash)}"]`)))
}

function removalWarning(torrent: RelayTorrent | null) {
  if (!torrent || torrent.promotionState === 'promoted') return ''
  if (torrent.promotedCount > 0) {
    return `Only ${torrent.promotedCount} of ${torrent.files.length} eligible video files have been promoted. Any unpromoted download data will be permanently lost.`
  }
  return 'This download has not been promoted. Its movie data will be permanently lost.'
}

async function removeTorrentData() {
  const torrent = removeConfirmTorrent.value
  const csrfToken = status.value?.csrfToken
  if (!torrent?.hashString || removing.value || !csrfToken) return
  removing.value = true

  try {
    await fetchJson<RelayRemovalResponse>('/api/relay/remove', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ hashString: torrent.hashString }),
    })
    const preservedMovies = torrent.promotedCount > 0
    removeConfirmTorrent.value = null
    const currentTorrent = torrents.value.find(({ hashString }) => hashString === torrent.hashString)
    if (currentTorrent?.id !== undefined) delete selections[currentTorrent.id]
    await refreshCompletedAfterCurrent()
    showToast(
      preservedMovies
        ? 'Torrent and download data removed. Promoted movies remain in Plex.'
        : 'Torrent and download data removed.',
    )
  } catch (requestError) {
    showToast(requestError instanceof Error ? requestError.message : String(requestError), 'error')
  } finally {
    removing.value = false
  }
}

function formatDate(timestamp?: number) {
  if (!timestamp) return 'Recently completed'
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(timestamp * 1000))
}

function formatClock(date: Date) {
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

function liveSeedingSeconds(torrent: RelayTorrent) {
  const reported = Math.max(0, Number(torrent.secondsSeeding) || 0)
  if (torrent.status !== 6) return reported
  return reported + Math.max(0, Math.floor((nowMs.value - torrentSnapshotAtMs.value) / 1000))
}

function formatRatio(ratio?: number) {
  const value = Number(ratio)
  return Number.isFinite(value) && value >= 0 ? value.toFixed(2) : '—'
}

function downloadProgress(download: RelayDownload) {
  return normalizedDownloadPercent(download.percentDone)
}

function formatProgress(download: RelayDownload) {
  const value = Math.round(downloadProgress(download) * 10) / 10
  return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`
}

function liveDownloadEta(download: RelayDownload) {
  if (download.etaSeconds === null || !Number.isFinite(download.etaSeconds)) return null
  const elapsed = download.status === 4
    ? Math.max(0, Math.floor((nowMs.value - downloadSnapshotAtMs.value) / 1000))
    : 0
  return Math.max(0, download.etaSeconds - elapsed)
}

function downloadStatusLabel(download: RelayDownload) {
  if (download.errorCode || download.error) return 'Needs attention'
  if (download.status === 0) return 'Paused'
  if (download.status === 1) return 'Verify queued'
  if (download.status === 2) return 'Checking'
  if (download.status === 3) return 'Queued'
  if (download.status === 4 && download.isStalled) return 'Waiting for peers'
  if (download.status === 4) return 'Downloading'
  return 'Preparing'
}

function downloadTone(download: RelayDownload) {
  if (download.errorCode || download.error) return 'download-error'
  if (download.status === 0) return 'download-paused'
  if ([1, 2].includes(download.status)) return 'download-checking'
  if (download.status === 3) return 'download-queued'
  return 'download-active'
}

function downloadEtaLabel(download: RelayDownload) {
  if (download.errorCode || download.error) return download.error || 'Transmission needs attention'
  if (download.status === 0) return 'Paused'
  if (download.status === 3) return 'Waiting in queue'
  if ([1, 2].includes(download.status)) return 'Checking local data'
  if (download.isStalled && !download.rateDownload) return 'Waiting for peers'
  const eta = liveDownloadEta(download)
  return eta === null ? 'Calculating ETA' : `${formatDuration(eta)} left`
}

function formatDownloadRate(rate: number) {
  return `${formatBytes(rate)}/s`
}

function relayStatusLabel(torrent: RelayTorrent) {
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

function relayStatusTone(torrent: RelayTorrent) {
  if (torrent.promotionState === 'promoted') return torrent.plexSyncState === 'indexed' ? 'synced' : 'waiting'
  if (torrent.promotionState === 'partial') return 'partial'
  if (torrent.promotionState === 'blocked' || torrent.conflictCount || torrent.promotionState === 'empty') return 'attention'
  return 'ready'
}

function fileStateLabel(file: RelayFile) {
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

function focusElement(element: HTMLElement | null | undefined) {
  if (!element) return
  element.focus({ preventScroll: true })
  element.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' })
}

function visibleElements(selector: string) {
  return [...document.querySelectorAll<HTMLElement>(selector)].filter((element) => {
    if (element.matches(':disabled')) return false
    const rect = element.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  })
}

function focusRelayLanding() {
  nextTick(() => {
    window.scrollTo(0, 0)
    document.querySelector<HTMLElement>('[data-view-nav="relay"]')?.focus({ preventScroll: true })
  })
}

function moveRelayFocus(direction: Direction) {
  const current = document.activeElement
  const relayNav = document.querySelector<HTMLElement>('[data-view-nav="relay"]')
  const refreshButton = document.querySelector<HTMLElement>('[data-refresh-button]')
  const cards = visibleElements('[data-download-card], [data-relay-card]')
  const actions = visibleElements('[data-relay-action]')
  const modalActions = visibleElements('[data-modal-action]')
  const modalClose = visibleElements('[data-modal-close]')[0]

  if (cancelDownload.value) {
    const [checkbox, keep, confirm] = modalActions
    if (direction === 'up') focusElement(checkbox)
    if (direction === 'down') focusElement(keep)
    if (direction === 'left' && current === confirm) focusElement(keep)
    if (direction === 'right' && current === keep) focusElement(confirm)
    return
  }

  if (confirmTorrent.value || removeConfirmTorrent.value) {
    if (current === modalClose) {
      if (direction === 'down') focusElement(modalActions[0])
      return
    }
    const modalIndex = modalActions.findIndex((action) => action === current)
    if (direction === 'up' && modalClose) focusElement(modalClose)
    if (direction === 'left') focusElement(modalActions[Math.max(0, modalIndex - 1)] || modalActions[0])
    if (direction === 'right') focusElement(modalActions[Math.min(modalActions.length - 1, modalIndex + 1)] || modalActions[0])
    return
  }

  if (!current || current === document.body) {
    focusElement(relayNav)
    return
  }

  if (current.matches(headerNavigationSelector)) {
    if (direction === 'left' || direction === 'right') moveHeaderFocus(direction)
    if (direction === 'up') focusElement(refreshButton)
    if (direction === 'down') focusElement(cards[0] || actions[0] || refreshButton)
    return
  }

  if (current === refreshButton) {
    if (direction === 'up') focusElement(relayNav)
    if (direction === 'down') focusElement(cards[0] || actions[0])
    return
  }

  if (current.matches('[data-download-action]')) {
    const card = current.closest<HTMLElement>('[data-download-card]')
    if (!card) return
    const target = direction === 'left' ? 'toggle' : 'cancel'
    if (direction === 'left' || direction === 'right') {
      focusElement(card.querySelector<HTMLElement>(`[data-download-action="${target}"]:not(:disabled)`))
    } else if (direction === 'up') focusElement(card)
    else focusElement(cards[cards.indexOf(card) + 1] || card)
    return
  }

  const cardIndex = cards.findIndex((card) => card === current)
  if (cardIndex !== -1) {
    if (direction === 'up') focusElement(cardIndex === 0 ? relayNav : cards[cardIndex - 1])
    if (direction === 'down') focusElement(cards[Math.min(cards.length - 1, cardIndex + 1)])
    if (direction === 'left') focusElement(relayNav)
    if (direction === 'right') {
      const cardAction = current.querySelector<HTMLElement>(CARD_ACTION_SELECTOR)
      focusElement(cardAction)
    }
    return
  }

  const actionIndex = actions.findIndex((action) => action === current)
  if (actionIndex === -1) {
    focusElement(actions[0] || relayNav)
    return
  }

  if (direction === 'up') {
    const parentCard = current.closest<HTMLElement>('[data-relay-card]')
    focusElement(actionIndex === 0 ? (parentCard || relayNav) : actions[actionIndex - 1])
  }
  if (direction === 'down') {
    focusElement(actions[Math.min(actions.length - 1, actionIndex + 1)])
  }
  if (direction === 'left') focusElement(current.closest<HTMLElement>('[data-relay-card]') || relayNav)
}

function onKeyDown(event: KeyboardEvent) {
  const code = event.keyCode || event.which
  const isBack = code === 461 || event.key === 'Escape'
  const current = document.activeElement

  if (isBack) {
    event.preventDefault()
    if (cancelDownload.value) closeDownloadCancellation()
    else if (removeConfirmTorrent.value) closeRemoveConfirmation()
    else if (confirmTorrent.value) closeConfirmation()
    else if (current?.matches('[data-download-action]')) focusElement(current.closest<HTMLElement>('[data-download-card]'))
    else emit('navigate', 'radar')
    return
  }

  if (cancelDownload.value && event.key === 'Tab') {
    event.preventDefault()
    const controls = visibleElements('[data-cancel-download-modal] [data-modal-action]')
    if (!controls.length) return
    const index = controls.findIndex((control) => control === current)
    const step = event.shiftKey ? -1 : 1
    focusElement(controls[(index + step + controls.length) % controls.length])
    return
  }

  if (cancelDownload.value && code === 13 && current?.matches('[data-delete-partial-files]')) {
    event.preventDefault()
    if (!event.repeat && !pendingDownloadAction.value) deletePartialFiles.value = !deletePartialFiles.value
    return
  }

  if (code === 13 && current?.matches('[data-modal-close]')) {
    event.preventDefault()
    closeRemoveConfirmation()
    return
  }

  if (code === 13 && current?.matches('[data-relay-card], [data-download-card]')) {
    event.preventDefault()
    const cardAction = current.querySelector<HTMLElement>(CARD_ACTION_SELECTOR)
    focusElement(cardAction)
    return
  }

  const direction = arrowDirections[code]
  if (direction) {
    event.preventDefault()
    moveRelayFocus(direction)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  refreshRelay()
  focusRelayLanding()
  clockTimer = window.setInterval(() => { nowMs.value = Date.now() }, 1000)
})

onBeforeUnmount(() => {
  refreshController.abort()
  window.clearInterval(clockTimer)
  window.clearTimeout(completedRefreshTimer)
  window.clearTimeout(downloadRefreshTimer)
  window.clearTimeout(toastTimer)
  window.removeEventListener('keydown', onKeyDown)
})
</script>

<template>
  <div class="relay-view app-shell">
    <div class="ambient ambient-one"></div>
    <div class="ambient ambient-two"></div>
    <div class="grid-glow"></div>

    <header class="topbar universe-topbar">
      <div class="brand" aria-label="Reel Relay">
        <span class="brand-mark" aria-hidden="true">
          <span class="relay-mark-transfer">
            <span class="relay-mark-file"></span>
            <span class="relay-mark-folder"></span>
          </span>
        </span>
        <span>
          <small>Transmission → Movies</small>
          <strong>Reel Relay</strong>
        </span>
      </div>

      <ViewSwitcher active="relay" @navigate="emit('navigate', $event)" />

      <div class="relay-topbar-status">
        <time>{{ formatClock(new Date(nowMs)) }}</time>
        <ReelAbout />
      </div>
    </header>

    <main>
      <section class="relay-overview">
        <div>
          <p class="section-kicker">COMPLETED DOWNLOADS</p>
          <h1>Ready to relay</h1>
        </div>

        <RefreshButton :busy="refreshingDownloads" @refresh="refreshRelay" />
      </section>

      <section v-if="downloads.length || downloadError" class="download-section" aria-labelledby="downloads-heading">
        <div class="download-heading">
          <div>
            <p class="section-kicker">TRANSMISSION ACTIVE</p>
            <h2 id="downloads-heading">In progress</h2>
          </div>
          <span v-if="!downloadError" class="download-cadence" :class="{ live: fastDownloadRefresh }">
            <i aria-hidden="true"></i>
            {{ downloads.length }} torrent{{ downloads.length === 1 ? '' : 's' }} · Auto {{ refreshIntervalSeconds }} sec
          </span>
        </div>

        <div v-if="downloadError" class="notice error-notice" role="status">
          <span aria-hidden="true">!</span>
          <div><strong>Download progress unavailable</strong><p>{{ downloadError }}</p></div>
        </div>

        <div v-if="downloads.length" class="download-list">
          <article
            v-for="download in downloads"
            :key="download.hashString || download.id"
            class="download-card reel-panel"
            :class="downloadTone(download)"
            data-download-card
            :data-download-hash="download.hashString"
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
              <div v-if="download.hashString" class="download-actions">
                <button
                  class="download-action reel-control"
                  data-download-action="toggle"
                  type="button"
                  :disabled="!status?.csrfToken || Boolean(pendingDownloadAction)"
                  @click="toggleDownload(download)"
                >{{ download.status === 0 ? 'Resume' : 'Pause' }}</button>
                <button
                  class="download-action download-cancel-action reel-control"
                  data-download-action="cancel"
                  type="button"
                  aria-label="Cancel download"
                  :disabled="!status?.csrfToken || Boolean(pendingDownloadAction)"
                  @click="openDownloadCancellation(download)"
                >Cancel</button>
              </div>
            </div>
          </article>
        </div>
      </section>

      <div class="relay-library">
        <section v-if="loadingCompleted || completedError" class="library-section" aria-labelledby="library-loading-heading">
          <div class="library-heading">
            <div>
              <p class="section-kicker">RELAY LIBRARY</p>
              <h2 id="library-loading-heading">Completed library</h2>
            </div>
          </div>

          <div v-if="completedError" class="notice error-notice">
            <span>!</span>
            <div><strong>Completed library unavailable</strong><p>{{ completedError }}</p></div>
            <button class="reel-control" data-relay-action @click="loadCompleted">Try again</button>
          </div>

          <div v-if="loadingCompleted" class="skeleton-list" aria-label="Loading completed downloads">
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
            class="torrent-card reel-panel"
            :class="[`state-${torrent.promotionState}`, { 'compact-promoted': torrent.promotionState === 'promoted', 'reel-cleared': torrent.removalClearance?.eligible }]"
            data-relay-card
            tabindex="0"
          >
            <div class="torrent-header">
              <div class="torrent-title-wrap">
                <div class="torrent-badges">
                  <span class="state-badge" :class="relayStatusTone(torrent)">{{ relayStatusLabel(torrent) }}</span>
                  <span v-if="torrent.promotionState !== 'promoted'" class="file-count">{{ torrent.files.length }} video{{ torrent.files.length === 1 ? '' : 's' }}</span>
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

            <div v-if="torrent.promotionState !== 'promoted' && torrent.files.length" class="file-list">
              <button
                v-for="file in torrent.files"
                :key="file.index"
                type="button"
                data-relay-action
                class="file-row reel-control"
                :class="[`file-${file.state}`, { selected: isFileSelected(torrent.id, file.index) }]"
                :disabled="file.state !== 'ready' || torrent.id === undefined"
                :aria-pressed="file.state === 'ready' ? isFileSelected(torrent.id, file.index) : undefined"
                @click="toggleSelection(torrent.id, file.index)"
              >
                <span class="checkbox" aria-hidden="true">
                  <span v-if="file.state === 'promoted'">↗</span>
                  <svg v-else-if="isFileSelected(torrent.id, file.index)" viewBox="0 0 20 20"><path d="m4 10 4 4 8-9" /></svg>
                  <span v-else-if="file.state !== 'ready'">!</span>
                </span>
                <span class="file-copy">
                  <strong>{{ file.name }}</strong>
                  <small>{{ file.relativePath }}</small>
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
                  class="promote-button reel-control"
                  data-relay-action
                  :disabled="!selectedIndexes(torrent.id).length"
                  @click="openConfirmation(torrent)"
                >
                  Promote selected
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6" /></svg>
                </button>
                <button
                  class="remove-button reel-control"
                  :class="{ cleared: torrent.removalClearance?.eligible }"
                  data-relay-action
                  :data-remove-torrent="torrent.hashString"
                  :disabled="!torrent.hashString"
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
      <div v-if="cancelDownload" class="modal-backdrop" @click.self="closeDownloadCancellation">
        <section class="confirm-modal" data-cancel-download-modal role="dialog" aria-modal="true" aria-labelledby="cancel-download-title">
          <h2 id="cancel-download-title">Cancel download?</h2>
          <div class="modal-torrent">{{ cancelDownload.name }}</div>
          <label class="cancel-download-option">
            <input
              v-model="deletePartialFiles"
              class="reel-control"
              data-modal-action
              data-delete-partial-files
              type="checkbox"
              :disabled="Boolean(pendingDownloadAction)"
            >
            Delete partial files
          </label>
          <p v-if="deletePartialFiles" class="modal-footnote">Transmission will permanently delete this download’s files.</p>
          <div class="modal-actions">
            <button class="secondary-button reel-control" data-modal-action data-cancel-download-keep type="button" :disabled="Boolean(pendingDownloadAction)" @click="closeDownloadCancellation">Keep downloading</button>
            <button class="danger-button reel-control" data-modal-action type="button" :disabled="Boolean(pendingDownloadAction)" @click="confirmDownloadCancellation">
              {{ pendingDownloadAction ? 'Canceling…' : deletePartialFiles ? 'Cancel and delete' : 'Cancel download' }}
            </button>
          </div>
        </section>
      </div>
    </Transition>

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
            <button class="secondary-button reel-control" data-modal-action="cancel" :disabled="promoting" @click="closeConfirmation">Cancel</button>
            <button class="promote-button reel-control" data-modal-action="confirm" :disabled="promoting" @click="promoteTorrent">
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
          <button class="modal-icon danger modal-close-button reel-control" data-modal-close type="button" aria-label="Close removal confirmation" @click="closeRemoveConfirmation">×</button>
          <p class="section-kicker danger-kicker">PERMANENT REMOVAL</p>
          <h2 id="remove-confirm-title">Remove torrent and data?</h2>
          <p class="modal-description">Transmission will stop tracking this torrent and permanently delete its downloaded data:</p>
          <div class="modal-torrent">{{ removeConfirmTorrent.name }}</div>
          <div v-if="removalWarning(removeConfirmTorrent)" class="modal-warning">
            <span>!</span>
            <p>{{ removalWarning(removeConfirmTorrent) }}</p>
          </div>
          <p class="modal-footnote"><strong>Promoted movie links are preserved</strong> and remain available to Plex.</p>
          <div class="modal-actions">
            <button class="secondary-button reel-control" data-modal-action data-remove-modal-action="cancel" :disabled="removing" @click="closeRemoveConfirmation">Cancel</button>
            <button class="danger-button reel-control" data-modal-action data-remove-modal-action="confirm" :disabled="removing" @click="removeTorrentData">
              {{ removing ? 'Removing…' : 'Remove torrent + data' }}
            </button>
          </div>
        </section>
      </div>
    </Transition>

    <ReelToast :toast="toast" />
  </div>
</template>

<style scoped src="../styles/relay.css"></style>
