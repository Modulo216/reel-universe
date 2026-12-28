export const LAUNCHER_VERSION_PARAMETER = 'launcherVersion'

export function isLauncherVersion(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(value)
}
