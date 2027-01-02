export type ApiError = { error: string }

export type AppStatusResponse = {
  status: 'ok'
  app: 'Reel Universe'
  version: string
  feedConfigured: true
  hostUptimeSeconds: number
  backendUptimeSeconds: number
}

export type ReelCertified = { rank: number; label: 'Reel Certified'; signals: string[] }

export type RadarRelease = {
  id: string
  title: string
  size: string
  category: string
  seeders: number
  leechers: number
  publishedAt: string
  publishedLabel: string
  iptorrentsUrl?: string
  posterUrl?: string
  avFit?: ReelCertified
}

export type RadarFeedResponse = {
  mode: 'search' | 'recommended'
  query: string
  fetchedAt: string
  lastBuildDate: string
  posterArtEnabled: boolean
  items: RadarRelease[]
  csrfToken: string
}

export type RadarLibraryMatchesResponse = {
  matches: string[]
  playbackMatches: { id: string; filename: string; folder?: string }[]
  csrfToken: string
}

export type RadarHandoffResponse =
  | { status: 'library-match'; matches: string[] }
  | { status: 'added' | 'duplicate'; torrent: { id: number; name: string; hashString: string | null } }

export type PlexStatus = {
  configured: boolean
  online: boolean
  libraryTitle: string | null
  scanning: boolean
  error: string | null
}

export type TransmissionTransferTotals = { uploadedBytes: number; downloadedBytes: number }

export type PlexPlaybackCounts = { activeStreams: number; transcodingStreams: number }

export type RelayDiagnostics = {
  transferTotals: TransmissionTransferTotals | null
  plexPlayback: PlexPlaybackCounts | null
  mediaFreeBytes: number | null
  cpuTemperatureCelsius: number | null
}

export type RelayStatusResponse = {
  app: 'Reel Relay'
  storage: { mounted: boolean; uuid: string | null; source: string | null; expectedUuid: string | null }
  transmission: { online: boolean; version: string | null; error?: string }
  diagnostics?: RelayDiagnostics
  plex: PlexStatus
  csrfToken: string
  minimumVideoSize: number
}

export type RelayDownload = {
  id?: number
  hashString?: string
  name?: string
  status: number
  percentDone: number
  totalSize: number
  downloadedSize: number
  remainingSize: number
  rateDownload: number
  etaSeconds: number | null
  peersConnected: number
  isStalled: boolean
  errorCode: number
  error: string
  addedDate: number
  activityDate: number
}

export type RelayDownloadAction =
  | { hashString: string; action: 'pause' | 'resume' }
  | { hashString: string; action: 'cancel'; deletePartialFiles: boolean }

export type RelayFile = {
  index: number
  name: string
  relativePath: string
  size: number
  bytesCompleted: number
  state: 'ready' | 'promoted' | 'conflict' | 'missing' | 'invalid'
  message: string
  plexState: 'not-linked' | 'unavailable' | 'indexed' | 'pending'
}

export type RelayTorrent = {
  id?: number
  hashString?: string
  name?: string
  percentDone?: number
  status?: number
  totalSize?: number
  addedDate?: number
  doneDate?: number
  secondsSeeding?: number
  uploadRatio?: number
  uploadedEver?: number
  rateUpload?: number
  promotionState: 'ready' | 'partial' | 'blocked' | 'empty' | 'promoted'
  removalClearance: {
    eligible: boolean
    seedTimeMet: boolean
    ratioMet: boolean
    reason: 'both' | 'seed-time' | 'ratio' | null
  }
  promotedCount: number
  plexIndexedCount: number
  plexSyncState: 'not-linked' | 'indexed' | 'pending'
  readyCount: number
  conflictCount: number
  files: RelayFile[]
}

export type RelayDownloadsResponse = { downloads: RelayDownload[]; refreshedAt: string }
export type RelayTorrentsResponse = RelayDownloadsResponse & { torrents: RelayTorrent[] }
export type PromotionResult = { index: number; name?: string; state: 'promoted' | 'skipped' | 'error'; message: string }
export type RelayPromotionResponse = { torrentId?: number; promoted: number; failed: number; results: PromotionResult[] }
export type RelayRemovalResponse = { torrentId?: number; name?: string; removed: true; deletedLocalData: true }

export type LibraryItem = {
  id: string
  title: string
  year: number | null
  name: string
  size: number
  completedAt?: number
  playStatus: 'ready' | 'unpromoted' | 'offline' | 'indexing' | 'multipart'
  posterUrl?: string
  verification: {
    state: 'verified' | 'compatible' | 'review' | 'unavailable'
    summary: string
    durationSeconds?: number | null
    warnings: string[]
  }
}

export type LibraryResponse = { items: LibraryItem[]; plexOnline: boolean; csrfToken: string }
export type PlaybackChoice = { id: string; label: string }
export type LibraryPlaybackResponse =
  | { ok: true; status?: never }
  | { status: 'choose-destination'; browserUrl: string; tvs: PlaybackChoice[] }
