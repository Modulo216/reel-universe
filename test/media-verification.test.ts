import assert from 'node:assert/strict'
import { test } from 'vitest'
import { analyzeProbe, verifyMediaFile } from '../server/media-verification.ts'

test('verifies a 4K HEVC HDR10 and E-AC-3 media file', () => {
  const result = analyzeProbe({
    format: { duration: '7200.5' },
    streams: [
      {
        codec_type: 'video', codec_name: 'hevc', profile: 'Main 10', width: 3840, height: 2160,
        pix_fmt: 'yuv420p10le', color_transfer: 'smpte2084', color_primaries: 'bt2020',
      },
      { codec_type: 'audio', codec_name: 'eac3', channels: 6, channel_layout: '5.1(side)' },
      { codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle' },
    ],
  }, { fileSizeBytes: 8 * 1024 ** 3 })

  assert.equal(result.state, 'verified')
  assert.equal(result.label, 'Reel Verified')
  assert.equal(result.summary, '4K · HEVC 10-bit · HDR10 · E-AC-3 5.1')
  assert.equal(result.video?.hdr, 'HDR10')
  assert.equal(result.audio?.channels, '5.1')
  assert.equal(result.durationSeconds, 7200.5)
})

test('uses the default audio track for verification and playback warnings', () => {
  const video = { codec_type: 'video', codec_name: 'hevc', width: 1920, height: 1080, pix_fmt: 'yuv420p10le' }
  const eac3 = { codec_type: 'audio', codec_name: 'eac3', channels: 6 }
  const flac = { codec_type: 'audio', codec_name: 'flac', channels: 6 }
  const truehd = { codec_type: 'audio', codec_name: 'truehd', channels: 8 }
  const fileSizeBytes = 5 * 1024 ** 3

  const unsupported = analyzeProbe({ streams: [video, eac3, { ...flac, disposition: { default: 1 } }] }, { fileSizeBytes })
  assert.equal(unsupported.state, 'review')
  assert.equal(unsupported.audio?.codec, 'FLAC')
  assert.match(unsupported.warnings[0], /Audio codec flac/)

  const verified = analyzeProbe({ streams: [video, truehd, { ...eac3, disposition: { default: 1 } }] }, { fileSizeBytes })
  assert.equal(verified.state, 'verified')
  assert.equal(verified.audio?.codec, 'E-AC-3')
  assert.deepEqual(verified.warnings, [])
})

test('uses the first audio track when no track is flagged as default', () => {
  const result = analyzeProbe({ streams: [
    { codec_type: 'video', codec_name: 'hevc', width: 1920, height: 1080, pix_fmt: 'yuv420p10le' },
    { codec_type: 'audio', codec_name: 'aac', channels: 2, disposition: { default: 0 } },
    { codec_type: 'audio', codec_name: 'eac3', channels: 6 },
  ] }, { fileSizeBytes: 5 * 1024 ** 3 })

  assert.equal(result.state, 'compatible')
  assert.equal(result.audio?.codec, 'AAC')
})

test('flags TrueHD Atmos for native Plex audio transcoding', () => {
  const result = analyzeProbe({
    streams: [
      {
        codec_type: 'video', codec_name: 'hevc', width: 3840, height: 2160, pix_fmt: 'yuv420p10le',
        side_data_list: [{ side_data_type: 'DOVI configuration record' }],
      },
      {
        codec_type: 'audio', codec_name: 'truehd', channels: 8, channel_layout: '7.1',
        tags: { title: 'Dolby TrueHD Atmos' },
      },
    ],
  }, { fileSizeBytes: 9 * 1024 ** 3 })

  assert.equal(result.state, 'review')
  assert.equal(result.label, 'Review media')
  assert.equal(result.summary, '4K · HEVC 10-bit · Dolby Vision · TrueHD Atmos 7.1')
  assert.equal(result.audio?.atmos, true)
  assert.equal(result.checks.premiumAudio, false)
  assert.match(result.warnings[0], /TrueHD may require audio transcoding/)
})

test('flags unsupported video and over-4K resolution for review', () => {
  const result = analyzeProbe({
    streams: [
      { codec_type: 'video', codec_name: 'mpeg2video', width: 7680, height: 4320 },
      { codec_type: 'audio', codec_name: 'eac3', channels: 6 },
    ],
  })

  assert.equal(result.state, 'review')
  assert.ok(result.warnings.some((warning) => /Video codec mpeg2video/.test(warning)))
  assert.ok(result.warnings.some((warning) => /Resolution exceeds the 4K/.test(warning)))
})

test('flags DTS-HD audio for review', () => {
  const result = analyzeProbe({
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 },
      { codec_type: 'audio', codec_name: 'dts', profile: 'DTS-HD MA', channels: 8, channel_layout: '7.1' },
    ],
  })

  assert.equal(result.state, 'review')
  assert.match(result.warnings[0], /DTS-HD/)
})

test('keeps playable media compatible without awarding Reel Verified', () => {
  const result = analyzeProbe({
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, pix_fmt: 'yuv420p' },
      { codec_type: 'audio', codec_name: 'aac', channels: 2, channel_layout: 'stereo' },
    ],
  }, { fileSizeBytes: 4 * 1024 ** 3 })

  assert.equal(result.state, 'compatible')
  assert.equal(result.label, 'Compatible')
  assert.equal(result.warnings.length, 0)
})

test('requires the preferred file-size ceiling for Reel Verified', () => {
  const result = analyzeProbe({
    streams: [
      { codec_type: 'video', codec_name: 'hevc', width: 3840, height: 2160, pix_fmt: 'yuv420p10le' },
      { codec_type: 'audio', codec_name: 'eac3', channels: 6, channel_layout: '5.1' },
    ],
  }, { fileSizeBytes: 12 * 1024 ** 3 })

  assert.equal(result.state, 'compatible')
  assert.equal(result.checks.preferredSize, false)
})

test('returns an unavailable result when ffprobe cannot inspect a file', async () => {
  const result = await verifyMediaFile('/fake/movie.mkv', {
    fileStat: async () => ({ size: 123, mtimeMs: 456 }),
    probe: async () => { throw new Error('probe failed') },
  })
  assert.equal(result.state, 'unavailable')
})

test('handles optional ffprobe metadata and skips attached cover images', () => {
  const result = analyzeProbe({
    format: { duration: 'N/A', format_name: 'matroska,webm' },
    streams: [
      { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } },
      { codec_type: 'video', codec_name: 'h264', height: 1080, side_data_list: null },
      { codec_type: 'audio', codec_name: 'aac', disposition: null, tags: { language: 'eng' } },
    ],
  })
  assert.equal(result.state, 'compatible')
  assert.equal(result.video?.codec, 'H.264')
  assert.equal(result.audio?.codec, 'AAC')
  assert.equal(result.durationSeconds, null)
})

test('keeps media with malformed default-audio metadata unavailable for auto-promotion', async () => {
  const result = await verifyMediaFile('/fake/malformed-default-audio.mkv', {
    fileStat: async () => ({ size: 123, mtimeMs: 456 }),
    probe: async () => ({
      streams: [
        { codec_type: 'video', codec_name: 'h264', height: 1080 },
        { codec_type: 'audio', codec_name: 'aac' },
        { codec_type: 'audio', codec_name: 'truehd', disposition: { default: 1 }, tags: { title: ['invalid'] } },
      ],
    }),
  })
  assert.equal(result.state, 'unavailable')
})
