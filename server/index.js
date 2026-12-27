import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { config } from './config.ts'
import { handleRequest } from './http-server.ts'
import { startAutoPromotion } from './relay.ts'

const { feedConfigPath: CONFIG_PATH, host: HOST, port: PORT } = config

const server = createServer(handleRequest)
server.listen(PORT, HOST, () => {
  console.log(`Reel Universe listening on http://${HOST}:${PORT}`)
  console.log(`Feed credentials loaded from ${CONFIG_PATH.replace(homedir(), '~')}`)
  startAutoPromotion()
})
