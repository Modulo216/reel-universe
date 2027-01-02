<script setup lang="ts">
import type { RelayDownload } from '../../shared/api.ts'

defineProps<{
  download: RelayDownload | null
  pending: boolean
}>()

const emit = defineEmits<{ close: []; confirm: [] }>()
const deletePartialFiles = defineModel<boolean>('deletePartialFiles', { required: true })
</script>

<template>
  <Transition name="modal">
    <div v-if="download" class="modal-backdrop" @click.self="emit('close')">
      <section class="confirm-modal" data-cancel-download-modal role="dialog" aria-modal="true" aria-labelledby="cancel-download-title" tabindex="-1">
        <h2 id="cancel-download-title">Cancel download?</h2>
        <div class="modal-torrent">{{ download.name }}</div>
        <label class="cancel-download-option">
          <input
            v-model="deletePartialFiles"
            class="reel-control"
            data-modal-action
            data-delete-partial-files
            type="checkbox"
            :disabled="pending"
          >
          Delete partial files
        </label>
        <p v-if="deletePartialFiles" class="modal-footnote">Transmission will permanently delete this download’s files.</p>
        <div class="modal-actions">
          <button class="secondary-button reel-control" data-modal-action data-cancel-download-keep type="button" :disabled="pending" @click="emit('close')">Keep downloading</button>
          <button class="danger-button reel-control" data-modal-action type="button" :disabled="pending" @click="emit('confirm')">
            {{ pending ? 'Canceling…' : deletePartialFiles ? 'Cancel and delete' : 'Cancel download' }}
          </button>
        </div>
      </section>
    </div>
  </Transition>
</template>

<style scoped src="../styles/relay-dialog.css"></style>

<style scoped>
.cancel-download-option {
  display: flex;
  align-items: center;
  margin-top: 16px;
  color: var(--muted-bright);
  cursor: pointer;
}

.cancel-download-option input {
  width: 20px;
  height: 20px;
  margin: 0 10px 0 0;
  accent-color: var(--amber);
  cursor: pointer;
}

.cancel-download-option input:focus-visible {
  outline: 2px solid var(--cyan);
  outline-offset: 3px;
}

.tv-view [data-cancel-download-modal] .modal-actions button {
  min-height: 48px;
  font-size: 16px;
}
</style>
