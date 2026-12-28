import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { getCpuTemperatureCelsius } from '../server/cpu-temperature.ts'

test('reads the warmest recognized CPU zone and ignores other sensors', async ({ onTestFinished }) => {
  const thermalRoot = await mkdtemp(join(tmpdir(), 'reel-thermal-'))
  onTestFinished(() => rm(thermalRoot, { recursive: true, force: true }))

  await Promise.all([
    ['gpu-thermal', '72000'],
    ['cpu-thermal', '49125'],
    ['x86_pkg_temp', '48500'],
    ['cpu_thermal', '52000 stale'],
    ['cpu1-thermal', '999000'],
  ].map(async ([type, temperature], index) => {
    const zone = join(thermalRoot, `thermal_zone${index}`)
    await mkdir(zone)
    await Promise.all([writeFile(join(zone, 'type'), `${type}\n`), writeFile(join(zone, 'temp'), `${temperature}\n`)])
  }))

  assert.equal(await getCpuTemperatureCelsius({ platform: 'linux', thermalRoot }), 49.125)
  assert.equal(await getCpuTemperatureCelsius({ platform: 'darwin', thermalRoot }), null)

  await rm(join(thermalRoot, 'thermal_zone1', 'temp'))
  assert.equal(await getCpuTemperatureCelsius({ platform: 'linux', thermalRoot }), 48.5)
  await rm(join(thermalRoot, 'thermal_zone2', 'temp'))
  assert.equal(await getCpuTemperatureCelsius({ platform: 'linux', thermalRoot }), null)
  assert.equal(await getCpuTemperatureCelsius({ platform: 'linux', thermalRoot: join(thermalRoot, 'missing') }), null)
})
