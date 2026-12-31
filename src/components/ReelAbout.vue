<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onDeactivated, ref, useId } from 'vue'
import type { AppStatusResponse, RelayStatusResponse } from '../../shared/api.ts'
import { isLauncherVersion, LAUNCHER_VERSION_PARAMETER } from '../../shared/webos-launcher.ts'
import { formatBytes, formatDuration } from '../display-formats.ts'
import { arrowDirections } from '../view-navigation.ts'

const titleId = useId()
const trigger = ref<HTMLButtonElement | null>(null)
const dialog = ref<HTMLElement | null>(null)
const content = ref<HTMLElement | null>(null)
const closeButton = ref<HTMLButtonElement | null>(null)
const isOpen = ref(false)
const piStatus = ref<Partial<AppStatusResponse> | null>()
const relayStatus = ref<Partial<RelayStatusResponse> | null>()
let aboutRequest: AbortController | undefined

const isTv = document.documentElement.classList.contains('tv-view')
const appVersion = __REEL_APP_VERSION__
const launcher = new URLSearchParams(window.location.hash.slice(1)).get(LAUNCHER_VERSION_PARAMETER)
const launcherVersion = isLauncherVersion(launcher) ? launcher : isTv ? 'Unavailable' : 'Browser session'
const browser = browserVersion(navigator.userAgent)

const piVersion = computed(() => piStatus.value === undefined ? 'Checking…' : piStatus.value?.version || 'Unavailable')
const cpuTemperature = computed(() => {
  if (relayStatus.value === undefined) return 'Checking…'
  const value = relayStatus.value?.diagnostics?.cpuTemperatureCelsius
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)}°C` : 'Unavailable'
})
const services = computed(() => [
  { name: 'Server', status: serviceState(piStatus.value === undefined, piStatus.value?.status === 'ok') },
  { name: 'Storage', status: serviceState(relayStatus.value === undefined, relayStatus.value?.storage?.mounted) },
  { name: 'Transmission', status: serviceState(relayStatus.value === undefined, relayStatus.value?.transmission?.online) },
  { name: 'Plex', status: serviceState(relayStatus.value === undefined, relayStatus.value?.plex?.online) },
])

function serviceState(checking: boolean, online: boolean | undefined) {
  if (checking) return 'Checking…'
  if (online === undefined) return 'Unavailable'
  return online ? 'Online' : 'Offline'
}

function measuredValue(value: number | null | undefined, checking: boolean, format: (value: number) => string) {
  if (checking) return 'Checking…'
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? format(value) : 'Unavailable'
}

function formatDiagnosticBytes(bytes: number) {
  return formatBytes(bytes, 1000)
}

function browserVersion(userAgent: string) {
  const candidates: [string, RegExp][] = [
    ['Edge', /\bEdg(?:e|A|iOS)?\/([\d.]+)/],
    ['Opera', /\b(?:OPR|OPiOS)\/([\d.]+)/],
    ['Samsung Internet', /\bSamsungBrowser\/([\d.]+)/],
    ['Firefox', /\b(?:Firefox|FxiOS)\/([\d.]+)/],
    [isTv ? 'Chromium' : 'Chrome', /\b(?:Chrome|CriOS)\/([\d.]+)/],
    ['Chromium', /\bChromium\/([\d.]+)/],
    ['Safari', /\bVersion\/([\d.]+).*\bSafari\//],
  ]
  for (const [name, pattern] of candidates) {
    const version = pattern.exec(userAgent)?.[1]
    if (version) return `${name} ${version}`
  }
  return 'Unavailable'
}

async function readStatus<T>(path: string, signal: AbortSignal): Promise<Partial<T> | null> {
  try {
    const response = await fetch(path, { cache: 'no-store', signal })
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}

async function loadAbout() {
  const request = new AbortController()
  aboutRequest = request
  const { signal } = request
  const timeout = window.setTimeout(() => request.abort(), 10_000)
  try {
    await Promise.all([
      readStatus<AppStatusResponse>('/api/status', signal).then((status) => {
        if (aboutRequest === request) piStatus.value = status
      }),
      readStatus<RelayStatusResponse>('/api/relay/status?include=diagnostics', signal).then((status) => {
        if (aboutRequest === request) relayStatus.value = status
      }),
    ])
  } finally {
    window.clearTimeout(timeout)
    if (aboutRequest === request) aboutRequest = undefined
  }
}

function keepDialogFocus(event: FocusEvent) {
  if (dialog.value && event.target instanceof Node && !dialog.value.contains(event.target)) {
    closeButton.value?.focus({ preventScroll: true })
  }
}

function handleDialogKeys(event: KeyboardEvent) {
  const code = event.keyCode || event.which
  const isBack = code === 461 || code === 27 || event.key === 'Escape'
  const isOk = code === 13 || event.key === 'Enter'
  const direction = arrowDirections[code]
  if (!isBack && !isOk && event.key !== 'Tab' && !direction) return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (isBack || (isOk && !event.repeat)) void closeAbout()
  if (content.value && (direction === 'up' || direction === 'down')) {
    content.value.scrollTop += direction === 'down' ? 80 : -80
  }
}

function clearDialogListeners() {
  window.removeEventListener('keydown', handleDialogKeys, true)
  window.removeEventListener('focusin', keepDialogFocus)
  const request = aboutRequest
  aboutRequest = undefined
  request?.abort()
}

async function openAbout() {
  if (isOpen.value) return
  isOpen.value = true
  piStatus.value = undefined
  relayStatus.value = undefined
  window.addEventListener('keydown', handleDialogKeys, true)
  window.addEventListener('focusin', keepDialogFocus)
  void loadAbout()
  await nextTick()
  closeButton.value?.focus({ preventScroll: true })
}

async function closeAbout() {
  isOpen.value = false
  clearDialogListeners()
  await nextTick()
  trigger.value?.focus({ preventScroll: true })
}

function handleTriggerKeys(event: KeyboardEvent) {
  if ((event.keyCode || event.which) !== 13 && event.key !== 'Enter') return
  event.preventDefault()
  if (!event.repeat) void openAbout()
}

onBeforeUnmount(clearDialogListeners)
onDeactivated(() => {
  isOpen.value = false
  clearDialogListeners()
})
</script>

<template>
  <button
    ref="trigger"
    class="about-button reel-control"
    type="button"
    data-about-button
    aria-label="About Reel Universe"
    aria-haspopup="dialog"
    @click="openAbout"
    @keydown="handleTriggerKeys"
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8" />
      <circle cx="12" cy="8" r="1" fill="currentColor" />
      <path d="M12 11.5v5" stroke="currentColor" stroke-linecap="round" stroke-width="2" />
    </svg>
  </button>
  <Teleport to="body">
    <div v-if="isOpen" class="about-backdrop" @click.self="closeAbout">
      <section ref="dialog" class="about-dialog" role="dialog" aria-modal="true" :aria-labelledby="titleId">
        <header class="about-heading">
          <h2 :id="titleId">About Reel Universe</h2>
          <button ref="closeButton" class="about-close reel-control" type="button" @click="closeAbout">Close</button>
        </header>
        <div ref="content" class="about-content">
          <ul class="about-services" aria-label="Service status" aria-live="polite">
            <li v-for="service in services" :key="service.name" :class="{ online: service.status === 'Online', offline: service.status === 'Offline' }">
              <i aria-hidden="true"></i>{{ service.name }} <small>{{ service.status }}</small>
            </li>
          </ul>
          <dl class="about-values">
            <div>
              <dt>Web app</dt>
              <dd>{{ appVersion }}</dd>
            </div>
            <div>
              <dt>Server</dt>
              <dd>{{ piVersion }}</dd>
            </div>
            <div>
              <dt>webOS launcher</dt>
              <dd>{{ launcherVersion }}</dd>
            </div>
            <div>
              <dt>Browser</dt>
              <dd>{{ browser }}</dd>
            </div>
          </dl>
          <section class="about-section">
            <h3>Uptime</h3>
            <dl class="about-values">
              <div>
                <dt>Server</dt>
                <dd>{{ measuredValue(piStatus?.hostUptimeSeconds, piStatus === undefined, formatDuration) }}</dd>
              </div>
              <div>
                <dt>Reel Universe backend</dt>
                <dd>{{ measuredValue(piStatus?.backendUptimeSeconds, piStatus === undefined, formatDuration) }}</dd>
              </div>
            </dl>
          </section>
          <section class="about-section">
            <h3>Transmission lifetime totals</h3>
            <dl class="about-values">
              <div>
                <dt>Uploaded</dt>
                <dd>{{ measuredValue(relayStatus?.diagnostics?.transferTotals?.uploadedBytes, relayStatus === undefined, formatDiagnosticBytes) }}</dd>
              </div>
              <div>
                <dt>Downloaded</dt>
                <dd>{{ measuredValue(relayStatus?.diagnostics?.transferTotals?.downloadedBytes, relayStatus === undefined, formatDiagnosticBytes) }}</dd>
              </div>
            </dl>
          </section>
          <section class="about-section">
            <h3>Plex playback</h3>
            <dl class="about-values">
              <div>
                <dt>Active streams</dt>
                <dd>{{ measuredValue(relayStatus?.diagnostics?.plexPlayback?.activeStreams, relayStatus === undefined, String) }}</dd>
              </div>
              <div>
                <dt>Transcoding</dt>
                <dd>{{ measuredValue(relayStatus?.diagnostics?.plexPlayback?.transcodingStreams, relayStatus === undefined, String) }}</dd>
              </div>
            </dl>
          </section>
          <section class="about-section">
            <h3>Hardware</h3>
            <dl class="about-values">
              <div>
                <dt>Media drive free space</dt>
                <dd>{{ measuredValue(relayStatus?.diagnostics?.mediaFreeBytes, relayStatus === undefined, formatDiagnosticBytes) }}</dd>
              </div>
              <div>
                <dt>CPU temperature</dt>
                <dd>{{ cpuTemperature }}</dd>
              </div>
            </dl>
          </section>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.about-button {
  display: inline-grid;
  flex: 0 0 auto;
  width: 42px;
  height: 42px;
  margin-left: 12px;
  padding: 0;
  place-items: center;
  border: 1px solid rgba(var(--reel-accent-rgb), 0.25);
  border-radius: 50%;
  color: rgb(var(--reel-accent-rgb));
  background: rgba(var(--reel-accent-rgb), 0.065);
  cursor: pointer;
}

.about-button svg {
  width: 23px;
  height: 23px;
}

.tv-view .about-button {
  width: 52px;
  height: 52px;
}

.tv-view .about-button svg {
  width: 29px;
  height: 29px;
}

.about-backdrop {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 30;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.76);
}

.about-dialog {
  --reel-accent-rgb: 153, 211, 227;
  --about-border: rgba(var(--reel-accent-rgb), 0.24);
  width: 100%;
  max-width: 740px;
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 30px;
  border: 1px solid var(--about-border);
  border-radius: 22px;
  background: linear-gradient(145deg, #192830, #111b22);
  box-shadow: 0 24px 90px rgba(0, 0, 0, 0.48);
}

.about-heading {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 22px;
}

.about-heading h2 {
  margin: 0;
  font-size: 28px;
  line-height: 1.15;
}

.about-close {
  flex: 0 0 auto;
  min-height: 44px;
  margin-left: 18px;
  padding: 8px 16px;
  border: 1px solid var(--about-border);
  border-radius: 10px;
  background: rgba(var(--reel-accent-rgb), 0.08);
  color: #e1f4f8;
  font-weight: 750;
  cursor: pointer;
}

.about-content {
  min-height: 0;
  overflow: auto;
}

.about-services {
  display: flex;
  flex-wrap: wrap;
  margin: 0 0 12px;
  padding: 0;
  list-style: none;
}

.about-services li {
  display: inline-flex;
  align-items: center;
  margin: 0 8px 8px 0;
  padding: 6px 10px;
  border: 1px solid var(--about-border);
  border-radius: 99px;
  color: #dbe8ed;
  font-size: 14px;
  font-weight: 700;
}

.about-services i {
  width: 8px;
  height: 8px;
  margin-right: 7px;
  border-radius: 50%;
  background: #879aa6;
}

.about-services .online { border-color: rgba(103, 239, 167, 0.27); }
.about-services .online i { background: #67efa7; }
.about-services .offline i { background: #f2a69a; }

.about-services small {
  margin-left: 6px;
  color: #a6bbc4;
  font-size: inherit;
  font-weight: 500;
}

.about-section {
  margin-top: 18px;
}

.about-section h3 {
  margin: 0 0 8px;
  font-size: 16px;
}

.about-values {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin: 0;
}

.about-values div {
  padding: 14px 16px;
  border: 1px solid var(--about-border);
  border-radius: 12px;
  background: rgba(var(--reel-accent-rgb), 0.045);
}

.about-values dt {
  color: #a6bbc4;
  font-size: 15px;
  font-weight: 700;
}

.about-values dd {
  margin: 6px 0 0;
  overflow-wrap: break-word;
  font-size: 19px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}

.tv-view .about-dialog {
  max-width: 820px;
  padding: 36px;
}

.tv-view .about-heading h2 { font-size: 34px; }
.tv-view .about-values dt,
.tv-view .about-services li { font-size: 17px; }
.tv-view .about-values dd { font-size: 24px; }
.tv-view .about-section h3 { font-size: 19px; }
.tv-view .about-close { min-height: 52px; font-size: 19px; }

@media (max-width: 520px) {
  .about-backdrop { padding: 14px; }
  .about-dialog,
  .tv-view .about-dialog { padding: 18px; }
  .about-heading h2,
  .tv-view .about-heading h2 { font-size: 23px; }
  .about-values div { padding: 11px; }
}
</style>
