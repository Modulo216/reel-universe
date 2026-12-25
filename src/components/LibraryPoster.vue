<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  src: { type: String, default: '' },
  eager: Boolean,
  viewport: Boolean,
})

const failedSrc = ref('')
const frame = ref(null)
const enteredViewport = ref(false)
const supportsObserver = typeof IntersectionObserver === 'function'
let observer

onMounted(() => {
  if (!props.viewport || !supportsObserver) return
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return
    enteredViewport.value = true
    observer.disconnect()
  })
  observer.observe(frame.value)
})

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <span ref="frame" class="library-poster" aria-hidden="true">
    <span class="poster-placeholder">▶</span>
    <img
      v-if="src && src !== failedSrc && (!viewport || eager || enteredViewport || !supportsObserver)"
      :key="src"
      :src="src"
      :loading="eager || (viewport && enteredViewport) ? 'eager' : 'lazy'"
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
  display: block;
  width: 100%;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--poster-background, linear-gradient(145deg, #392a1a, #201810));
}

.library-poster::before {
  /* A percentage padding keeps the poster frame on webOS 5. */
  content: '';
  display: block;
  padding-top: 150%;
}

.poster-placeholder {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  color: var(--poster-placeholder, rgba(255, 201, 117, 0.4));
  font-size: 26px;
  font-size: clamp(18px, 3vw, 34px);
}

img {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
