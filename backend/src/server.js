import { createApp } from './app.js'
import { connectDb, disconnectDb } from './config/db.js'
import { loadConfig } from './config/env.js'

async function start() {
  const config = loadConfig()
  await connectDb(config.mongodbUri)

  const app = createApp(config)
  const server = app.listen(config.port, () => {
    console.info(`Karya-Setu API listening on http://localhost:${config.port} (${config.nodeEnv})`)
  })

  const shutdown = async (signal) => {
    console.info(`Received ${signal}, closing server...`)
    server.close(async () => {
      await disconnectDb()
      process.exit(0)
    })
  }

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

start().catch((err) => {
  console.error('Failed to start Karya-Setu API:', err.message)
  process.exit(1)
})
