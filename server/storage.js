import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

export async function findStorageMount(root) {
  try {
    const { stdout } = await exec('findmnt', ['--json', '-M', root, '-o', 'UUID,SOURCE'], { timeout: 2_000 })
    const { uuid, source } = JSON.parse(stdout).filesystems?.[0] || {}
    return { uuid: uuid || null, source: source || null }
  } catch {
    return { uuid: null, source: null }
  }
}
