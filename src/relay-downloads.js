const FAST_REFRESH_STATUSES = new Set([1, 2, 3, 4])

export function needsFastDownloadRefresh(downloads = []) {
  return downloads.some((download) => (
    FAST_REFRESH_STATUSES.has(Number(download?.status))
    && (Number(download?.percentDone) < 1 || Number(download?.remainingSize) > 0)
  ))
}

export function normalizedDownloadPercent(value) {
  return Math.min(100, Math.max(0, (Number(value) || 0) * 100))
}
