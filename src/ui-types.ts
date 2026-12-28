import type { LibraryPlaybackResponse } from '../shared/api.ts'

export type ToastTone = 'pending' | 'success' | 'warning' | 'duplicate' | 'error'
export type Toast = { message: string; title: string; tone: ToastTone }

export type PlaybackDestination = Extract<LibraryPlaybackResponse, { status: 'choose-destination' }> & {
  id: string
  title: string
  csrfToken: string
}
