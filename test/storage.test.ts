import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { findStorageMount } from '../server/storage.ts'

const execFile = vi.hoisted(() => vi.fn<(
  command: string, args: string[], options: { timeout: number },
  callback: (error: Error | null, result?: { stdout: string }) => void,
) => void>())
vi.mock('node:child_process', () => ({ execFile }))

test('reads the first mount and accepts extra fields and missing UUIDs', async () => {
  execFile.mockImplementationOnce((command, args, options, callback) => {
    assert.equal(command, 'findmnt')
    assert.deepEqual(args, ['--json', '-M', '/media/storage drive', '-o', 'UUID,SOURCE'])
    assert.deepEqual(options, { timeout: 2_000 })
    callback(null, { stdout: JSON.stringify({ filesystems: [
      { uuid: 'fixture-drive', source: '/dev/sda1', fstype: 'ext4' },
      { uuid: 'other-drive', source: '/dev/sdb1' },
    ] }) })
  })
  assert.deepEqual(await findStorageMount('/media/storage drive'), { uuid: 'fixture-drive', source: '/dev/sda1' })

  execFile.mockImplementationOnce((_command, _args, _options, callback) => {
    callback(null, { stdout: '{"filesystems":[{"uuid":null,"source":"tmpfs"}]}' })
  })
  assert.deepEqual(await findStorageMount('/storage'), { uuid: null, source: 'tmpfs' })
})

test('falls back to an untrusted mount when findmnt fails or returns unusable data', async () => {
  const noMount = { uuid: null, source: null }
  for (const stdout of ['', '{"filesystems":[]}', '{"filesystems":[{"uuid":17,"source":"/dev/sda1"}]}']) {
    execFile.mockImplementationOnce((_command, _args, _options, callback) => callback(null, { stdout }))
    assert.deepEqual(await findStorageMount('/storage'), noMount)
  }
  execFile.mockImplementationOnce((_command, _args, _options, callback) => callback(new Error('findmnt unavailable')))
  assert.deepEqual(await findStorageMount('/storage'), noMount)
})
