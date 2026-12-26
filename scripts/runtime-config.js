import { statSync } from 'node:fs'
import path from 'node:path'
import { PROJECT_ROOT, readConfig } from '../server/config.js'

function report(action, projectDir) {
  const settings = readConfig({ projectDir })
  if (action === 'port') return console.log(settings.port)
  if (action === 'health-url') return console.log(settings.healthUrl.href)
  if (action === 'feed-path') return console.log(settings.feedConfigPath)
  if (action !== 'start') throw new Error('Unknown runtime configuration action.')

  const feedFile = statSync(settings.feedConfigPath, { throwIfNoEntry: false })
  if (!feedFile?.isFile() || !feedFile.size) throw new Error('Feed configuration is missing. Run scripts/install-feed-url.sh.')
  if ((feedFile.mode & 0o777) !== 0o600) throw new Error('The private feed configuration needs file mode 600.')
  if (!statSync(path.join(projectDir, 'dist/index.html'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('The frontend build is missing. Run npm run build.')
  }
  console.log(settings.healthUrl.href)
  console.log(settings.publicUrl?.origin || settings.healthUrl.origin)
}

try {
  report(process.argv[2], process.argv[3] || PROJECT_ROOT)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
