import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { config } from './server/config.js'

export default defineConfig({
  plugins: [vue()],
  build: {
    // The 2020 LG GX runs Chromium 68 on webOS 5.x.
    target: 'chrome68',
  },
  server: {
    proxy: {
      '/api': config.healthUrl.origin,
    },
  },
})
