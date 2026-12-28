import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { findmntResultSchema } from './schemas/storage.ts'

const exec = promisify(execFile)

export async function findStorageMount(root: string) {
  try {
    const { stdout } = await exec('findmnt', ['--json', '-M', root, '-o', 'UUID,SOURCE'], { timeout: 2_000 })
    const result = findmntResultSchema.safeParse(JSON.parse(stdout))
    if (result.success) return { uuid: result.data?.uuid || null, source: result.data?.source || null }
  } catch {}
  return { uuid: null, source: null }
}
