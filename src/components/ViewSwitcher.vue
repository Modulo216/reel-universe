<script setup lang="ts">
import type { ViewName } from '../view-navigation.ts'

defineProps<{ active: ViewName }>()

const emit = defineEmits<{ navigate: [view: ViewName] }>()
</script>

<template>
  <nav class="view-switcher" aria-label="Reel Universe views">
    <button
      class="reel-control"
      type="button"
      data-view-nav="radar"
      :class="{ active: active === 'radar' }"
      :aria-current="active === 'radar' ? 'page' : undefined"
      @click="emit('navigate', 'radar')"
    >
      <span class="view-dot radar-dot" aria-hidden="true"></span>
      Radar
    </button>
    <button
      class="reel-control"
      type="button"
      data-view-nav="relay"
      :class="{ active: active === 'relay' }"
      :aria-current="active === 'relay' ? 'page' : undefined"
      @click="emit('navigate', 'relay')"
    >
      <span class="view-dot relay-dot" aria-hidden="true"></span>
      Relay
    </button>
    <button
      class="reel-control"
      type="button"
      data-view-nav="library"
      :class="{ active: active === 'library' }"
      :aria-current="active === 'library' ? 'page' : undefined"
      @click="emit('navigate', 'library')"
    >
      <span class="view-dot library-dot" aria-hidden="true"></span>
      Library
    </button>
  </nav>
</template>
