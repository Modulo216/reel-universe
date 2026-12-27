<script setup lang="ts">
import { useId } from 'vue'

defineProps<{ certified?: boolean }>()

const id = useId()
const gold = `url(#${id}-gold)`
const wash = `url(#${id}-wash)`
</script>

<template>
  <div
    class="reel-verified-seal"
    :class="{ 'certified-seal': certified }"
    :aria-label="certified ? undefined : 'Reel Verified — premium AV fit'"
    :aria-hidden="certified ? 'true' : undefined"
  >
    <svg viewBox="0 0 220 220" role="img" aria-hidden="true">
      <defs>
        <linearGradient :id="`${id}-gold`" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#fff0a8" />
          <stop offset="0.42" stop-color="#f6c453" />
          <stop offset="1" stop-color="#cc7f17" />
        </linearGradient>
        <radialGradient :id="`${id}-wash`" cx="38%" cy="28%" r="75%">
          <stop offset="0" stop-color="#ffe99a" stop-opacity="0.28" />
          <stop offset="1" stop-color="#c77510" stop-opacity="0.08" />
        </radialGradient>
      </defs>

      <g :fill="gold">
        <circle cx="110" cy="110" r="96" :fill="wash" />
        <g class="seal-rays">
          <polygon
            v-for="index in 32"
            :key="index"
            points="110,0 101.5,20 118.5,20"
            :transform="`rotate(${(index - 1) * 11.25} 110 110)`"
          />
        </g>

        <circle cx="110" cy="110" r="91" :stroke="gold" class="seal-outer" />
        <circle cx="110" cy="110" r="80" :stroke="gold" class="seal-ring" />
        <circle cx="110" cy="110" r="70" :stroke="gold" class="seal-dashes" />

        <text x="110" y="58" class="seal-kicker">REEL</text>
        <text x="110" y="76" class="seal-stars">★  ★  ★</text>

        <path class="seal-ribbon" d="M22 86h176l-10 24 10 24H22l10-24-10-24Z" />
        <path class="seal-ribbon-edge" d="M32 88h156v44H32z" />
        <text x="110" y="119" class="seal-title">{{ certified ? 'CERTIFIED' : 'VERIFIED' }}</text>

        <text x="110" y="158" class="seal-premium">{{ certified ? 'AV FIT' : 'PREMIUM AV' }}</text>
        <text x="110" y="178" class="seal-stars seal-stars-bottom">★  ★  ★</text>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.reel-verified-seal {
  position: absolute;
  z-index: 2;
  top: 48%;
  right: 15%;
  width: 200px;
  height: 200px;
  color: #f6c453;
  opacity: 0.15;
  pointer-events: none;
  transform: translateY(-50%) rotate(19deg);
  filter: drop-shadow(0 6px 14px rgba(212, 132, 23, 0.22));
}

svg {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}

.seal-outer,
.seal-ring,
.seal-dashes {
  fill: none;
}

.seal-outer {
  stroke-width: 5;
}

.seal-ring {
  stroke-width: 2.5;
}

.seal-dashes {
  stroke-width: 2;
  stroke-dasharray: 2.5 5;
}

.seal-kicker,
.seal-title,
.seal-premium,
.seal-stars {
  text-anchor: middle;
  font-family: Arial, Helvetica, sans-serif;
  font-weight: 900;
}

.seal-kicker {
  font-size: 21px;
  letter-spacing: 8px;
}

.seal-stars {
  font-size: 10px;
  letter-spacing: 3px;
}

.seal-ribbon-edge {
  fill: rgba(48, 33, 13, 0.12);
  stroke: rgba(255, 245, 195, 0.55);
  stroke-width: 1.5;
}

.seal-title {
  fill: #34250f;
  font-size: 27px;
  letter-spacing: 0.8px;
}

.certified-seal .seal-title {
  font-size: 24px;
}

.seal-premium {
  font-size: 15px;
  letter-spacing: 3.5px;
}

.seal-stars-bottom {
  font-size: 8px;
  letter-spacing: 1.5px;
}

@media (min-width: 1600px) {
  .reel-verified-seal {
    width: 240px;
    height: 240px;
  }
}

@media (max-width: 1100px) {
  .reel-verified-seal {
    right: 18%;
    width: 150px;
    height: 150px;
  }
}

</style>
