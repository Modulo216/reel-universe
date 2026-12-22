<script setup>
defineProps({
  active: {
    type: String,
    required: true,
  },
})

const emit = defineEmits(['navigate'])
</script>

<template>
  <nav class="view-switcher" aria-label="Reel Universe views">
    <button
      type="button"
      data-view-nav="radar"
      :class="{ active: active === 'radar' }"
      :aria-current="active === 'radar' ? 'page' : undefined"
      @click="emit('navigate', 'radar')"
    >
      <span class="view-dot radar-dot"></span>
      Radar
    </button>
    <button
      type="button"
      data-view-nav="relay"
      :class="{ active: active === 'relay' }"
      :aria-current="active === 'relay' ? 'page' : undefined"
      @click="emit('navigate', 'relay')"
    >
      <span class="view-dot relay-dot"></span>
      Relay
    </button>
  </nav>
</template>
