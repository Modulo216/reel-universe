<script setup lang="ts">
import type { RelayDownload } from '../../shared/api.ts'
import { formatBytes, formatDuration } from '../display-formats.ts'
import { normalizedDownloadPercent } from '../relay-downloads.ts'

const props = defineProps<{
  download: RelayDownload
  nowMs: number
  snapshotAtMs: number
  actionsDisabled: boolean
}>()

const emit = defineEmits<{ toggle: []; cancel: [] }>()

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
    ? Math.max(0, Math.floor((props.nowMs - props.snapshotAtMs) / 1000))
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
</script>

<template>
  <article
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
        <span>{{ formatBytes(download.rateDownload) }}/s</span>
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
          :disabled="actionsDisabled"
          @click="emit('toggle')"
        >{{ download.status === 0 ? 'Resume' : 'Pause' }}</button>
        <button
          class="download-action download-cancel-action reel-control"
          data-download-action="cancel"
          type="button"
          aria-label="Cancel download"
          :disabled="actionsDisabled"
          @click="emit('cancel')"
        >Cancel</button>
      </div>
    </div>
  </article>
</template>

<style scoped src="../styles/relay-download-card.css"></style>
