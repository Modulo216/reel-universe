<script setup lang="ts">
import { computed } from 'vue'
import type { RelayFile, RelayTorrent } from '../../shared/api.ts'
import { formatBytes, formatDuration } from '../display-formats.ts'

const props = defineProps<{
  torrent: RelayTorrent
  selectedFileIndexes?: ReadonlySet<number>
  nowMs: number
  snapshotAtMs: number
}>()

const emit = defineEmits<{
  'toggle-file': [fileIndex: number]
  promote: [trigger: EventTarget | null]
  remove: [trigger: EventTarget | null]
}>()
const selectedCount = computed(() => props.selectedFileIndexes?.size ?? 0)

function isFileSelected(fileIndex: number) {
  return props.selectedFileIndexes?.has(fileIndex) ?? false
}

function formatDate(timestamp?: number) {
  if (!timestamp) return 'Recently completed'
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(timestamp * 1000))
}

function liveSeedingSeconds(torrent: RelayTorrent) {
  const reported = Math.max(0, Number(torrent.secondsSeeding) || 0)
  if (torrent.status !== 6) return reported
  return reported + Math.max(0, Math.floor((props.nowMs - props.snapshotAtMs) / 1000))
}

function formatRatio(ratio?: number) {
  const value = Number(ratio)
  return Number.isFinite(value) && value >= 0 ? value.toFixed(2) : '—'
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
</script>

<template>
  <article
    class="torrent-card reel-panel"
    :class="[`state-${torrent.promotionState}`, { 'compact-promoted': torrent.promotionState === 'promoted', 'reel-cleared': torrent.removalClearance?.eligible }]"
    data-relay-card
    :data-relay-hash="torrent.hashString"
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
        :class="[`file-${file.state}`, { selected: isFileSelected(file.index) }]"
        :disabled="file.state !== 'ready' || !torrent.hashString"
        :aria-pressed="file.state === 'ready' ? isFileSelected(file.index) : undefined"
        @click="emit('toggle-file', file.index)"
      >
        <span class="checkbox" aria-hidden="true">
          <span v-if="file.state === 'promoted'">↗</span>
          <svg v-else-if="isFileSelected(file.index)" viewBox="0 0 20 20"><path d="m4 10 4 4 8-9" /></svg>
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
        <p><strong>{{ selectedCount }} selected</strong><small>Hard links use no extra disk space</small></p>
      </div>

      <div class="torrent-actions">
        <button
          v-if="torrent.readyCount"
          class="promote-button reel-control"
          data-relay-action
          type="button"
          :disabled="!selectedCount"
          @click="emit('promote', $event.currentTarget)"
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
          @click="emit('remove', $event.currentTarget)"
        >
          Remove
          <span aria-hidden="true">×</span>
        </button>
      </div>
    </div>
  </article>
</template>

<style scoped src="../styles/relay-torrent-card.css"></style>
<style scoped src="../styles/relay-promote-button.css"></style>
