<script setup lang="ts">
import { ref } from 'vue'
import type { ViewName } from './view-navigation.ts'
import RadarView from './views/RadarView.vue'
import RelayView from './views/RelayView.vue'
import LibraryView from './views/LibraryView.vue'

const activeView = ref<ViewName>('radar')

function navigate(view: ViewName) {
  if (!['radar', 'relay', 'library'].includes(view) || activeView.value === view) return
  activeView.value = view
  window.scrollTo(0, 0)
}
</script>

<template>
  <KeepAlive>
    <RadarView v-if="activeView === 'radar'" @navigate="navigate" />
  </KeepAlive>
  <RelayView v-if="activeView === 'relay'" @navigate="navigate" />
  <LibraryView v-else-if="activeView === 'library'" @navigate="navigate" />
</template>
