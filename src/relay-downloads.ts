const FAST_REFRESH_STATUSES = new Set([1, 2, 3, 4])

type DownloadProgress = {
  status?: unknown
  percentDone?: unknown
  remainingSize?: unknown
}

export function needsFastDownloadRefresh(downloads: readonly (DownloadProgress | null | undefined)[] = []) {
  return downloads.some((download) => (
    FAST_REFRESH_STATUSES.has(Number(download?.status))
    && (Number(download?.percentDone) < 1 || Number(download?.remainingSize) > 0)
  ))
}

export function normalizedDownloadPercent(value: unknown) {
  return Math.min(100, Math.max(0, (Number(value) || 0) * 100))
}
