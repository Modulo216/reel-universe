<script setup lang="ts">
import type { RadarRelease } from '../../shared/api.ts'
import ReelVerifiedSeal from './ReelVerifiedSeal.vue'

defineProps<{ item: RadarRelease; adding: boolean }>()

const emit = defineEmits<{ close: []; add: [] }>()
const isTv = document.documentElement.classList.contains('tv-view')
</script>

<template>
  <section
    class="detail-modal"
    :class="item.avFit ? `certified-rank-${item.avFit.rank}` : null"
    role="dialog"
    aria-modal="true"
    aria-labelledby="detail-title"
    tabindex="-1"
  >
    <ReelVerifiedSeal v-if="item.avFit" class="certified-watermark" certified />
    <div class="detail-content">
      <div class="detail-topline">
        <div class="detail-tags">
          <span class="category-pill">{{ item.category }}</span>
          <span v-if="item.avFit" class="certified-badge">
            REEL CERTIFIED <b>#{{ item.avFit.rank }}</b>
          </span>
        </div>
        <button class="detail-close reel-control" data-focusable type="button" aria-label="Close details" @click="emit('close')">×</button>
      </div>
      <p class="section-kicker">RELEASE DETAILS</p>
      <h2 id="detail-title">{{ item.title }}</h2>
      <div class="detail-stats">
        <div><span>SIZE</span><strong>{{ item.size }}</strong></div>
        <div><span>SEEDERS</span><strong class="positive">{{ item.seeders }}</strong></div>
        <div><span>LEECHERS</span><strong>{{ item.leechers }}</strong></div>
        <div><span>ADDED</span><strong>{{ item.publishedLabel }}</strong></div>
      </div>
      <a
        v-if="!isTv && item.iptorrentsUrl"
        class="iptorrents-link"
        :href="item.iptorrentsUrl"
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
          :disabled="adding"
          @click="emit('add')"
        >
          {{ adding ? 'Checking library…' : 'Add to Transmission' }}
          <span aria-hidden="true">↗</span>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped src="../styles/radar-dialog.css"></style>
<style scoped src="../styles/radar-release-badges.css"></style>
<style scoped src="../styles/radar-release-details.css"></style>
