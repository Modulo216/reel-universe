<script setup lang="ts">
import type { RadarRelease } from '../../shared/api.ts'
import LibraryPoster from './LibraryPoster.vue'

defineProps<{
  item: RadarRelease
  index: number
  showPoster: boolean
}>()

const emit = defineEmits<{ open: [trigger: EventTarget | null] }>()
</script>

<template>
  <button
    :data-item-id="item.id"
    :data-card-index="index"
    class="release-card reel-panel"
    :class="[
      { 'with-poster': showPoster },
      item.avFit ? ['reel-certified', `certified-rank-${item.avFit.rank}`] : [],
    ]"
    data-focusable
    type="button"
    @click="emit('open', $event.currentTarget)"
  >
    <div class="card-glow"></div>
    <div class="release-layout">
      <LibraryPoster v-if="showPoster" class="radar-card-poster" :src="item.posterUrl" viewport />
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
</template>

<style scoped src="../styles/radar-release.css"></style>
<style scoped src="../styles/radar-release-badges.css"></style>
<style scoped src="../styles/radar-release-card.css"></style>
