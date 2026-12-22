<script setup>
import { ref } from 'vue'
import RadarView from './views/RadarView.vue'
import RelayView from './views/RelayView.vue'

const activeView = ref('radar')

function navigate(view) {
  if (!['radar', 'relay'].includes(view) || activeView.value === view) return
  activeView.value = view
  window.scrollTo(0, 0)
}
</script>

<template>
  <RadarView v-if="activeView === 'radar'" @navigate="navigate" />
  <RelayView v-else @navigate="navigate" />
</template>
