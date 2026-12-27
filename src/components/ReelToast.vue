<script setup lang="ts">
import type { Toast } from '../ui-types.ts'

withDefaults(defineProps<{ toast?: Toast | null }>(), { toast: null })

const icons = { pending: '↓', success: '✓', warning: '!', duplicate: '↻', error: '×' }
</script>

<template>
  <Transition name="reel-toast">
    <div
      v-if="toast"
      class="reel-toast"
      :class="toast.tone"
      :role="toast.tone === 'error' ? 'alert' : 'status'"
      aria-atomic="true"
    >
      <span class="reel-toast-icon" aria-hidden="true">{{ icons[toast.tone] }}</span>
      <div>
        <strong>{{ toast.title }}</strong>
        <p>{{ toast.message }}</p>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.reel-toast {
  --toast-accent: 113, 246, 189;
  position: fixed;
  z-index: 40;
  right: 34px;
  bottom: 34px;
  right: clamp(16px, 3vw, 48px);
  bottom: clamp(16px, 3vw, 44px);
  display: flex;
  width: calc(100vw - 68px);
  max-width: 560px;
  min-height: 108px;
  align-items: center;
  padding: 22px 24px;
  border: 1px solid rgba(var(--toast-accent), 0.34);
  border-radius: 20px;
  color: #dff9ee;
  background: rgba(9, 38, 30, 0.96);
  box-shadow: 0 26px 85px rgba(0, 0, 0, 0.55), 0 0 40px rgba(var(--toast-accent), 0.09);
  backdrop-filter: blur(18px);
  pointer-events: none;
}

.reel-toast.warning,
.reel-toast.duplicate {
  --toast-accent: 255, 203, 107;
  color: #fff0c5;
  background: rgba(43, 34, 15, 0.97);
}

.reel-toast.error {
  --toast-accent: 255, 123, 145;
  color: #ffd9df;
  background: rgba(48, 17, 23, 0.97);
}

.reel-toast-icon {
  display: grid;
  width: 58px;
  height: 58px;
  flex: 0 0 58px;
  margin-right: 18px;
  place-items: center;
  border-radius: 17px;
  color: #151211;
  background: rgb(var(--toast-accent));
  box-shadow: 0 0 24px rgba(var(--toast-accent), 0.2);
  font-size: 28px;
  font-weight: 900;
}

.reel-toast.pending .reel-toast-icon {
  animation: toast-handoff 1.4s ease-in-out infinite;
}

@keyframes toast-handoff {
  50% { transform: translateY(4px); opacity: 0.72; }
}

.reel-toast > div {
  min-width: 0;
  overflow-wrap: anywhere;
}

.reel-toast strong {
  display: block;
  font-size: 22px;
  letter-spacing: -0.02em;
}

.reel-toast p {
  margin: 6px 0 0;
  font-size: 17px;
  font-weight: 600;
  line-height: 1.35;
  opacity: 0.82;
}

.reel-toast-enter-active,
.reel-toast-leave-active {
  transition: opacity 180ms ease, transform 180ms ease;
}

.reel-toast-enter-from,
.reel-toast-leave-to {
  opacity: 0;
  transform: translateY(18px) scale(0.97);
}

@media (max-width: 620px) {
  .reel-toast {
    right: 16px;
    bottom: 16px;
    width: calc(100vw - 32px);
    min-height: 90px;
    padding: 15px;
  }
  .reel-toast-icon { width: 46px; height: 46px; flex-basis: 46px; margin-right: 12px; }
  .reel-toast strong { font-size: 19px; }
}

@media (prefers-reduced-motion: reduce) {
  .reel-toast.pending .reel-toast-icon { animation: none; }
  .reel-toast-enter-active,
  .reel-toast-leave-active { transition: none; }
}
</style>
