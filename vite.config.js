import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  build: {
    // The 2020 LG GX runs Chromium 68 on webOS 5.x.
    target: 'chrome68',
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8788',
    },
  },
})
