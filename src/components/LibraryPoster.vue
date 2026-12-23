<script setup>
import { ref } from 'vue'

defineProps({
  src: { type: String, default: '' },
  eager: Boolean,
})

const failedSrc = ref('')
</script>

<template>
  <span class="library-poster" aria-hidden="true">
    <span class="poster-placeholder">▶</span>
    <img
      v-if="src && src !== failedSrc"
      :key="src"
      :src="src"
      :loading="eager ? 'eager' : 'lazy'"
      decoding="async"
      width="400"
      height="600"
      alt=""
      @error="failedSrc = $event.currentTarget.getAttribute('src')"
    />
  </span>
</template>

<style scoped>
.library-poster {
  position: relative;
  display: grid;
  width: 100%;
  aspect-ratio: 2 / 3;
  place-items: center;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: linear-gradient(145deg, #392a1a, #201810);
}

.poster-placeholder {
  color: rgba(255, 201, 117, 0.4);
  font-size: clamp(18px, 3vw, 34px);
}

img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
