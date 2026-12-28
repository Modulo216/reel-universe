import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { PROJECT_ROOT, readConfig } from '../server/config.ts'

async function report(action: string | undefined, projectDir: string) {
  const settings = readConfig({ projectDir })
  if (action === 'port') return console.log(settings.port)
  if (action === 'health-url') return console.log(settings.healthUrl.href)
  if (action === 'deploy-host') return console.log(settings.deployHost)
  if (action !== 'start') throw new Error('Unknown runtime configuration action.')

  const { validateRecommendedFeedUrl } = await import('../server/feed.ts')
  const feedFile = statSync(settings.feedConfigPath, { throwIfNoEntry: false })
  if (!feedFile?.isFile() || !feedFile.size) {
    throw new Error(`Save the IPTorrents Recommended Torrents download RSS URL in ${settings.feedConfigPath} with file mode 600.`)
  }
  if ((feedFile.mode & 0o777) !== 0o600) throw new Error('The private feed configuration needs file mode 600.')
  validateRecommendedFeedUrl(readFileSync(settings.feedConfigPath, 'utf8'))
  if (!statSync(path.join(projectDir, 'dist/index.html'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('The frontend build is missing. Run npm run build.')
  }
  console.log(settings.healthUrl.href)
  console.log(settings.publicUrl?.origin || settings.healthUrl.origin)
}

try {
  await report(process.argv[2], process.argv[3] || PROJECT_ROOT)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
