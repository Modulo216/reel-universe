import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PROJECT_ROOT, readConfig } from '../server/config.js'
function installFeed(destination, url) {
  const directory = path.dirname(destination)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const staging = mkdtempSync(path.join(directory, '.reel-feed-'))
  try {
    const stagedFile = path.join(staging, 'feed-url')
    writeFileSync(stagedFile, `${url}\n`, { mode: 0o600, flag: 'wx' })
    renameSync(stagedFile, destination)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  console.log(`Private feed configuration installed at ${destination}.`)
}

async function report(action, projectDir) {
  const settings = readConfig({ projectDir })
  if (action === 'port') return console.log(settings.port)
  if (action === 'health-url') return console.log(settings.healthUrl.href)
  if (action === 'deploy-host') return console.log(settings.deployHost)
  if (action !== 'install-feed' && action !== 'start') throw new Error('Unknown runtime configuration action.')

  const { validateRecommendedFeedUrl } = await import('../server/feed.js')
  if (action === 'install-feed') return installFeed(settings.feedConfigPath, validateRecommendedFeedUrl(readFileSync(0, 'utf8')))

  const feedFile = statSync(settings.feedConfigPath, { throwIfNoEntry: false })
  if (!feedFile?.isFile() || !feedFile.size) throw new Error('Feed configuration is missing. Run scripts/install-feed-url.sh.')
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
  console.error(error.message)
  process.exitCode = 1
}
