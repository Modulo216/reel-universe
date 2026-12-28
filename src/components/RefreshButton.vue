<script setup lang="ts">
defineProps<{ busy?: boolean }>()
defineEmits<{ refresh: [] }>()
</script>

<template>
  <button
    class="reel-refresh reel-control"
    data-refresh-button
    type="button"
    :aria-disabled="busy || undefined"
    :aria-busy="busy"
    @click="!busy && $emit('refresh')"
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M20 11a8 8 0 1 0-2.34 5.66M20 4v7h-7" />
    </svg>
    <span>{{ busy ? 'Refreshing…' : 'Refresh' }}</span>
  </button>
</template>

<style scoped>
.reel-refresh {
  display: inline-flex;
  width: 164px;
  min-height: 52px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  padding: 0 14px;
  border: 1px solid rgba(var(--reel-accent-rgb), 0.23);
  border-radius: 14px;
  color: #e7eeeb;
  background: rgba(var(--reel-accent-rgb), 0.065);
  font-size: 17px;
  font-weight: 750;
  cursor: pointer;
  white-space: nowrap;
}

svg {
  width: 21px;
  flex: 0 0 21px;
  margin-right: 9px;
  stroke: rgb(var(--reel-accent-rgb));
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  fill: none;
}

button[aria-busy="true"] {
  cursor: progress;
}

button[aria-busy="true"] svg {
  animation: reel-spin 0.85s linear infinite;
}

@keyframes reel-spin { to { transform: rotate(360deg); } }

@media (max-width: 620px) {
  .reel-refresh { width: 148px; min-height: 48px; font-size: 15px; }
}

@media (prefers-reduced-motion: reduce) {
  button[aria-busy="true"] svg { animation: none; }
}
</style>
