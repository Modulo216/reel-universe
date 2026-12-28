import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { APP_VERSION, config } from './server/config.ts'

export default defineConfig({
  plugins: [vue()],
  define: { __REEL_APP_VERSION__: JSON.stringify(APP_VERSION) },
  build: {
    // Keep the frontend compatible with older webOS browsers.
    target: 'chrome68',
  },
  server: {
    proxy: {
      '/api': config.healthUrl.origin,
    },
  },
})
