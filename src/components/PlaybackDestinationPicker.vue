<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import type { PlaybackChoice } from '../../shared/api.ts'
import { requestPlexPlayback } from '../plex-playback.ts'
import type { PlaybackDestination } from '../ui-types.ts'

const props = defineProps<{ choice: PlaybackDestination }>()
const emit = defineEmits<{ cancel: []; browser: []; tv: [label: string] }>()
const dialog = ref<HTMLElement | null>(null)
const browser = ref<HTMLAnchorElement | null>(null)
const pendingTv = ref('')
const error = ref('')
const arrowSteps: Partial<Record<number, number>> = { 37: -1, 38: -1, 39: 1, 40: 1 }

function cancel() {
  if (!pendingTv.value) emit('cancel')
}

function openBrowser(event: MouseEvent) {
  if (pendingTv.value) event.preventDefault()
  else emit('browser')
}

async function playOnTv(tv: PlaybackChoice, button: EventTarget | null) {
  if (pendingTv.value) return
  error.value = ''
  pendingTv.value = tv.id
  dialog.value?.focus({ preventScroll: true })
  try {
    await requestPlexPlayback(props.choice.id, props.choice.csrfToken, tv.id)
    emit('tv', tv.label)
  } catch (playbackError) {
    error.value = playbackError instanceof Error ? playbackError.message : String(playbackError)
    pendingTv.value = ''
    await nextTick()
    if (button instanceof HTMLElement) button.focus({ preventScroll: true })
  }
}

function onKeydown(event: KeyboardEvent) {
  const code = event.keyCode || event.which
  if (code === 461 || event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancel()
    return
  }

  const step = event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : arrowSteps[code]
  if (!step) return
  event.preventDefault()
  event.stopPropagation()
  if (pendingTv.value || !dialog.value) return
  const actions = [...dialog.value.querySelectorAll<HTMLElement>('[data-playback-destination]')]
  const current = actions.findIndex((action) => action === document.activeElement)
  const start = current === -1 ? (step > 0 ? -1 : 0) : current
  actions[(start + step + actions.length) % actions.length]?.focus()
}

onMounted(() => browser.value?.focus({ preventScroll: true }))
</script>

<template>
  <div class="destination-backdrop" @click.self="cancel">
    <section
      ref="dialog"
      class="destination-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="playback-destination-title"
      :aria-busy="Boolean(pendingTv)"
      tabindex="-1"
      @keydown="onKeydown"
    >
      <h2 id="playback-destination-title">Where do you want to watch?</h2>
      <p class="destination-movie">{{ choice.title }}</p>

      <div class="destination-options">
        <a
          ref="browser"
          class="destination-choice reel-control"
          data-playback-destination
          :href="choice.browserUrl"
          target="_blank"
          rel="noopener noreferrer"
          :aria-disabled="Boolean(pendingTv)"
          :tabindex="pendingTv ? -1 : 0"
          @click="openBrowser"
        >
          <span>This Browser</span>
          <small>Open Plex Web ↗</small>
        </a>
        <button
          v-for="tv in choice.tvs"
          :key="tv.id"
          class="destination-choice reel-control"
          data-playback-destination
          type="button"
          :disabled="Boolean(pendingTv)"
          @click="playOnTv(tv, $event.currentTarget)"
        >
          <span>{{ tv.label }}</span>
          <small v-if="pendingTv === tv.id">Opening Plex…</small>
          <span v-else aria-hidden="true">›</span>
        </button>
      </div>

      <p v-if="error" class="destination-error" role="alert">{{ error }}</p>

      <button
        class="destination-cancel reel-control"
        data-playback-destination
        type="button"
        :disabled="Boolean(pendingTv)"
        @click="cancel"
      >Cancel</button>
    </section>
  </div>
</template>

<style scoped>
.destination-backdrop {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 25;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.76);
}

.destination-dialog {
  --destination-accent: var(--mint, var(--gold, #ffc975));
  width: 100%;
  max-width: 590px;
  max-height: 90vh;
  overflow: auto;
  padding: 36px;
  border: 1px solid var(--line);
  border-radius: 24px;
  outline: 0;
  background: var(--panel-bright, #2a2117);
  box-shadow: 0 24px 90px rgba(0, 0, 0, 0.48);
}

.destination-dialog h2 {
  margin: 0;
  font-size: 30px;
  line-height: 1.15;
}

.destination-movie {
  margin: 10px 0 22px;
  color: var(--muted);
  font-size: 18px;
  overflow-wrap: break-word;
}

.destination-options {
  display: grid;
  gap: 10px;
}

.destination-choice,
.destination-cancel {
  min-height: 52px;
  padding: 12px 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  color: var(--destination-accent);
  background: rgba(255, 255, 255, 0.05);
  font: inherit;
  font-size: 18px;
  font-weight: 750;
  cursor: pointer;
}

.destination-choice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  text-align: left;
  text-decoration: none;
}

.destination-choice small {
  margin-left: 16px;
  color: var(--muted);
  font-size: 14px;
  text-align: right;
}

.destination-cancel {
  display: block;
  margin: 18px 0 0 auto;
  color: inherit;
}

.destination-choice:disabled,
.destination-choice[aria-disabled='true'],
.destination-cancel:disabled {
  opacity: 0.55;
  cursor: default;
}

.destination-error {
  margin: 16px 0 0;
  color: #ffb8ad;
  line-height: 1.4;
}

@media (max-width: 480px) {
  .destination-backdrop { padding: 16px; }
  .destination-dialog { padding: 24px; }
  .destination-dialog h2 { font-size: 25px; }
}
</style>
