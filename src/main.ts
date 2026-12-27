import { createApp } from 'vue'
import App from './App.vue'
import './styles.css'

if (window.webOS || /\b(?:web[o0]s|smart-?tv)\b/i.test(navigator.userAgent)) {
  document.documentElement.classList.add('tv-view')
}

createApp(App).mount('#app')
