import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const CPU_ZONE_TYPE = /^(?:cpu(?:[-_]?\d+)?(?:[-_]thermal)?|x86_pkg_temp)$/i

export async function getCpuTemperatureCelsius({
  platform = process.platform,
  thermalRoot = '/sys/class/thermal',
} = {}): Promise<number | null> {
  if (platform !== 'linux') return null

  const zones = await readdir(thermalRoot).catch(() => [])
  const options = { encoding: 'utf8', signal: AbortSignal.timeout(750) } as const
  const temperatures = await Promise.all(zones.filter((zone) => /^thermal_zone\d+$/.test(zone)).map(async (zone) => {
    try {
      const type = await readFile(join(thermalRoot, zone, 'type'), options)
      if (!CPU_ZONE_TYPE.test(type.trim())) return null

      const raw = (await readFile(join(thermalRoot, zone, 'temp'), options)).trim()
      if (!/^-?\d+$/.test(raw)) return null
      const celsius = Number(raw) / 1000
      return celsius >= -273.15 && celsius <= 200 ? celsius : null
    } catch {
      return null
    }
  }))

  const available = temperatures.filter((temperature) => temperature !== null)
  return available.length ? Math.max(...available) : null
}
