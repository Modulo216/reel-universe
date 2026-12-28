import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'vitest'

const exec = promisify(execFile)
const helper = fileURLToPath(new URL('../scripts/service-pid.sh', import.meta.url))

test.skipIf(process.platform !== 'linux')('recognizes both release entrypoints and only the exact project path', async ({ onTestFinished }) => {
  const project = await mkdtemp(path.join(tmpdir(), 'reel service '))
  const children: ReturnType<typeof spawn>[] = []
  onTestFinished(async () => {
    await Promise.all(children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const exit = once(child, 'exit')
      child.kill()
      await exit
    }))
    await rm(project, { recursive: true, force: true })
  })

  const serverDir = path.join(project, 'server')
  await mkdir(serverDir)
  const match = (pid: string, root = project) => exec('bash', [
    '-c', 'source "$1" && is_reel_universe_pid "$2" "$3"', 'service-pid', helper, root, pid,
  ], { timeout: 2_000 })
  for (const name of ['index.js', 'index.ts', 'index-old.ts']) {
    const entrypoint = path.join(serverDir, name)
    await writeFile(entrypoint, "console.log('ready')\nsetInterval(() => {}, 1000)\n")
    const child = spawn(process.execPath, [entrypoint], { stdio: ['ignore', 'pipe', 'inherit'] })
    children.push(child)
    await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => assert.fail('Fixture exited before startup.')),
    ])
    const pid = String(child.pid)
    if (name === 'index-old.ts') await assert.rejects(match(pid), { code: 1 })
    else await match(pid)
    await assert.rejects(match(pid, path.join(project, 'other')), { code: 1 })
  }
  await assert.rejects(match('0'), { code: 1 })
})
