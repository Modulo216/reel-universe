<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type {
  ApiError,
  RelayDownload,
  RelayDownloadAction,
  RelayDownloadsResponse,
  RelayPromotionResponse,
  RelayRemovalResponse,
  RelayStatusResponse,
  RelayTorrent,
  RelayTorrentsResponse,
} from '../../shared/api.ts'
import ReelAbout from '../components/ReelAbout.vue'
import ReelToast from '../components/ReelToast.vue'
import RefreshButton from '../components/RefreshButton.vue'
import RelayCancelDownloadDialog from '../components/RelayCancelDownloadDialog.vue'
import RelayDownloadCard from '../components/RelayDownloadCard.vue'
import RelayTorrentCard from '../components/RelayTorrentCard.vue'
import ViewSwitcher from '../components/ViewSwitcher.vue'
import { needsFastDownloadRefresh } from '../relay-downloads.ts'
import type { Toast } from '../ui-types.ts'
import { arrowDirections, canFocus, handleDialogTab, headerNavigationSelector, keepFocusInDialog, moveHeaderFocus } from '../view-navigation.ts'
import type { Direction, ViewName } from '../view-navigation.ts'

const emit = defineEmits<{ navigate: [view: ViewName] }>()

const relayRoot = ref<HTMLElement | null>(null)
const status = ref<RelayStatusResponse | null>(null)
const torrents = ref<RelayTorrent[]>([])
const downloads = ref<RelayDownload[]>([])
const loadingCompleted = ref(true)
const refreshingDownloads = ref(false)
const promoting = ref(false)
const removing = ref(false)
const completedError = ref('')
const downloadError = ref('')
const confirmTorrent = ref<{ hashString: string; fileIndexes: number[]; name?: string } | null>(null)
const removeConfirmTorrent = ref<RelayTorrent | null>(null)
const cancelDownload = ref<RelayDownload | null>(null)
const deletePartialFiles = ref(true)
const pendingDownloadAction = ref<RelayDownloadAction | null>(null)
const toast = ref<Toast | null>(null)
const nowMs = ref(Date.now())
const torrentSnapshotAtMs = ref(Date.now())
const downloadSnapshotAtMs = ref(Date.now())
const selections = reactive(new Map<string, Set<number>>())
const refreshController = new AbortController()
const { signal } = refreshController
let completedRefreshTimer: number | undefined
let downloadRefreshTimer: number | undefined
let clockTimer: number | undefined
let toastTimer: number | undefined
let completedRequest: Promise<void> | null = null
let downloadsRequest: Promise<void> | null = null
let torrentDialogTrigger: HTMLElement | null = null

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
  const currentHashes = new Set<string>()
  for (const torrent of torrents.value) {
    const { hashString } = torrent
    if (!hashString) continue
    currentHashes.add(hashString)
    const readyIndexes = new Set(torrent.files.filter((file) => file.state === 'ready').map((file) => file.index))
    const current = selections.get(hashString)
    selections.set(hashString, current ? new Set([...current].filter((index) => readyIndexes.has(index))) : readyIndexes)
  }
  for (const hashString of selections.keys()) {
    if (!currentHashes.has(hashString)) selections.delete(hashString)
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
  const dialog = action === 'cancel' ? activeDialog() : null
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
        const current = document.activeElement
        if (current === document.body || current === startingFocus || dialog?.contains(current)) {
          focusDownloadControls(hashString, action === 'cancel' ? 'cancel' : 'toggle')
        }
      }
    }
  }
}

function toggleSelection(hashString: string | undefined, fileIndex: number) {
  if (!hashString) return
  const current = new Set(selections.get(hashString))
  if (current.has(fileIndex)) current.delete(fileIndex)
  else current.add(fileIndex)
  selections.set(hashString, current)
}

function openConfirmation(torrent: RelayTorrent, trigger: EventTarget | null) {
  const { hashString, name } = torrent
  if (!hashString) return
  const fileIndexes = [...(selections.get(hashString) || [])]
  if (!fileIndexes.length) return
  torrentDialogTrigger = trigger instanceof HTMLElement ? trigger : null
  confirmTorrent.value = { hashString, fileIndexes, name }
  nextTick(() => focusElement(document.querySelector<HTMLElement>('[data-modal-action="cancel"]')))
}

function closeConfirmation() {
  if (!confirmTorrent.value) return
  const { hashString } = confirmTorrent.value
  confirmTorrent.value = null
  restoreTorrentFocus(hashString, '.promote-button')
}

async function promoteTorrent() {
  const torrent = confirmTorrent.value
  const csrfToken = status.value?.csrfToken
  if (!torrent || !csrfToken || promoting.value) return
  promoting.value = true
  try {
    const result = await fetchJson<RelayPromotionResponse>('/api/relay/promote', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ hashString: torrent.hashString, fileIndexes: torrent.fileIndexes }),
    })
    if (result.failed) showToast(`${result.promoted} promoted, ${result.failed} need attention.`, 'warning')
    else showToast(result.promoted === 1 ? 'Movie linked to the movies folder.' : `${result.promoted} movies linked to the movies folder.`)
    await refreshCompletedAfterCurrent()
    if (confirmTorrent.value === torrent) closeConfirmation()
  } catch (requestError) {
    showToast(requestError instanceof Error ? requestError.message : String(requestError), 'error')
  } finally {
    promoting.value = false
  }
}

function openRemoveConfirmation(torrent: RelayTorrent, trigger: EventTarget | null) {
  if (!torrent.hashString) return
  torrentDialogTrigger = trigger instanceof HTMLElement ? trigger : null
  removeConfirmTorrent.value = torrent
  nextTick(() => focusElement(document.querySelector<HTMLElement>('[data-remove-modal-action="cancel"]')))
}

function closeRemoveConfirmation() {
  const hash = removeConfirmTorrent.value?.hashString
  removeConfirmTorrent.value = null
  if (hash) restoreTorrentFocus(hash, '.remove-button')
}

function restoreTorrentFocus(hash: string, control: string) {
  const trigger = torrentDialogTrigger
  torrentDialogTrigger = null
  void nextTick(() => {
    if (signal.aborted) return
    const card = relayRoot.value?.querySelector<HTMLElement>(`[data-relay-hash="${CSS.escape(hash)}"]`)
    const button = card?.querySelector<HTMLElement>(control)
    focusElement([trigger, button, card, visibleElements('[data-relay-card], [data-download-card]')[0],
      relayRoot.value?.querySelector<HTMLElement>('[data-view-nav="relay"]')].find(canFocus))
  })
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
    selections.delete(torrent.hashString)
    await refreshCompletedAfterCurrent()
    if (removeConfirmTorrent.value === torrent) closeRemoveConfirmation()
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

function formatClock(date: Date) {
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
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

function activeDialog() {
  const titleId = cancelDownload.value ? 'cancel-download-title'
    : removeConfirmTorrent.value ? 'remove-confirm-title'
    : confirmTorrent.value ? 'confirm-title' : null
  return titleId ? relayRoot.value?.querySelector<HTMLElement>(`[aria-labelledby="${titleId}"]`) || null : null
}

function onDialogFocus() {
  keepFocusInDialog(activeDialog())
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
  const dialog = activeDialog()
  const modalActions = [...(dialog?.querySelectorAll<HTMLElement>('[data-modal-action]') || [])].filter(canFocus)
  const modalClose = dialog?.querySelector<HTMLElement>('[data-modal-close]')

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

  if (handleDialogTab(event, activeDialog())) return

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
  window.addEventListener('focusin', onDialogFocus)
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
  window.removeEventListener('focusin', onDialogFocus)
})

watch([pendingDownloadAction, promoting, removing], onDialogFocus, { flush: 'post' })
</script>

<template>
  <div ref="relayRoot" class="relay-view app-shell">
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
          <RelayDownloadCard
            v-for="download in downloads"
            :key="download.hashString || download.id"
            :download="download"
            :now-ms="nowMs"
            :snapshot-at-ms="downloadSnapshotAtMs"
            :actions-disabled="!status?.csrfToken || Boolean(pendingDownloadAction)"
            @toggle="toggleDownload(download)"
            @cancel="openDownloadCancellation(download)"
          />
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
              <RelayTorrentCard
                v-for="torrent in section.torrents"
                :key="torrent.hashString || torrent.id"
                :torrent="torrent"
                :selected-file-indexes="torrent.hashString ? selections.get(torrent.hashString) : undefined"
                :now-ms="nowMs"
                :snapshot-at-ms="torrentSnapshotAtMs"
                @toggle-file="toggleSelection(torrent.hashString, $event)"
                @promote="openConfirmation(torrent, $event)"
                @remove="openRemoveConfirmation(torrent, $event)"
              />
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

    <RelayCancelDownloadDialog
      v-model:delete-partial-files="deletePartialFiles"
      :download="cancelDownload"
      :pending="Boolean(pendingDownloadAction)"
      @close="closeDownloadCancellation"
      @confirm="confirmDownloadCancellation"
    />

    <Transition name="modal">
      <div v-if="confirmTorrent" class="modal-backdrop" @click.self="closeConfirmation">
        <section class="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title" tabindex="-1">
          <div class="modal-icon">↗</div>
          <p class="section-kicker">Final check</p>
          <h2 id="confirm-title">Promote selected files?</h2>
          <p class="modal-description">This will hard-link <strong>{{ confirmTorrent.fileIndexes.length }}</strong> selected video{{ confirmTorrent.fileIndexes.length === 1 ? '' : 's' }} from:</p>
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
        <section class="confirm-modal remove-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="remove-confirm-title" tabindex="-1">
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

<style scoped src="../styles/relay-dialog.css"></style>
<style scoped src="../styles/relay.css"></style>
<style scoped src="../styles/relay-promote-button.css"></style>
